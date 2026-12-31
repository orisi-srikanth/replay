package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/twmb/franz-go/pkg/kgo"
	"google.golang.org/protobuf/proto"

	"replay/pkg/envelope"
	"replay/pkg/envelope/pb"
	"replay/pkg/config"
	"replay/pkg/kafka"
	"replay/pkg/metrics"
)

const (
	serviceName         = "event-extractor"
	consumerGroup       = "event-extractor-v1"
	topicRaw            = "replay.raw.v1"
	topicEvents         = "replay.events.v1"
	topicDLQ            = "replay.dlq.v1"
	maxDecompressedSize = 5 << 20 // 5 MB gzip-bomb guard
	maxTextLen          = 200
)

type ExtractedEvent struct {
	envelope.SemanticEvent
	EventID   string  `json:"event_id,omitempty"`
	RelX      float32 `json:"rel_x,omitempty"`
	RelY      float32 `json:"rel_y,omitempty"`
	PageY     uint32  `json:"page_y,omitempty"`
	ViewportW uint16  `json:"viewport_w,omitempty"`
}

type rawBatchJSON struct {
	Events []rawEventJSON `json:"events"`
}

type rawEventJSON struct {
	EventID   string         `json:"event_id"`
	Timestamp string         `json:"timestamp"`
	EventType string         `json:"event_type"`
	Data      map[string]any `json:"data"`
}

type dlqMessage struct {
	Service    string    `json:"service"`
	Topic      string    `json:"topic"`
	Partition  int32     `json:"partition"`
	Offset     int64     `json:"offset"`
	Key        string    `json:"key"`
	Reason     string    `json:"reason"`
	FailedAt   time.Time `json:"failed_at"`
	PayloadB64 string    `json:"payload_b64"`
}

func main() {
	config.LoadDotEnv()
	addr := getEnv("EVENT_EXTRACTOR_ADDR", ":8092")
	brokers := strings.Split(mustEnv("KAFKA_BROKERS"), ",")

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	consumer, err := kafka.NewConsumer(brokers, consumerGroup, topicRaw)
	if err != nil {
		log.Fatalf("kafka consumer init failed: %v", err)
	}
	defer consumer.Close()

	producer, err := kafka.NewProducer(brokers)
	if err != nil {
		log.Fatalf("kafka producer init failed: %v", err)
	}
	defer producer.Close()

	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"status":"ready"}`))
	})
	mux.Handle("GET /metrics", metrics.Handler())

	srv := &http.Server{Addr: addr, Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	go func() {
		log.Printf("%s listening on %s", serviceName, addr)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("metrics server failed: %v", err)
		}
	}()

	for ctx.Err() == nil {
		fetches := consumer.PollFetches(ctx)
		if ctx.Err() != nil {
			break
		}
		if errs := fetches.Errors(); len(errs) > 0 {
			for _, fe := range errs {
				log.Printf("fetch error (topic=%s part=%d): %v", fe.Topic, fe.Partition, fe.Err)
			}
			continue
		}

		iter := fetches.RecordIter()
		for !iter.Done() {
			rec := iter.Next()
			if err := processRecord(ctx, producer, rec); err != nil {
				log.Printf("processing failed (offset=%d): %v", rec.Offset, err)
				metrics.ConsumerLagErrors.WithLabelValues(serviceName).Inc()
				continue // do not commit so Kafka redelivers
			}
			if err := consumer.CommitRecords(ctx, rec); err != nil && ctx.Err() == nil {
				log.Printf("offset commit failed (offset=%d): %v", rec.Offset, err)
			}
		}
	}

	log.Printf("shutting down %s...", serviceName)
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = srv.Shutdown(shutdownCtx)
}

func processRecord(ctx context.Context, producer *kgo.Client, rec *kgo.Record) error {
	var env pb.RawBatchEnvelope
	if err := proto.Unmarshal(rec.Value, &env); err != nil {
		return sendToDLQ(ctx, producer, rec, "protobuf_unmarshal_failed: "+err.Error())
	}

	jsonBytes, err := decodePayload(env.Payload, env.PayloadEncoding)
	if err != nil {
		return sendToDLQ(ctx, producer, rec, "payload_decode_failed: "+err.Error())
	}

	extracted, err := extractSemanticEvents(&env, jsonBytes)
	if err != nil {
		return sendToDLQ(ctx, producer, rec, "json_parse_failed: "+err.Error())
	}

	for _, ev := range extracted {
		pubCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		err := kafka.ProduceJSON(pubCtx, producer, topicEvents, env.SessionId, ev)
		cancel()
		if err != nil {
			return err // retry whole batch; downstream dedupes by event_id
		}
		metrics.KafkaProduced.WithLabelValues(topicEvents).Inc()
	}
	return nil
}

func decodePayload(payload []byte, encoding string) ([]byte, error) {
	if !strings.EqualFold(encoding, "gzip") {
		if len(payload) > maxDecompressedSize {
			return nil, fmt.Errorf("raw payload exceeds %d bytes", maxDecompressedSize)
		}
		return payload, nil
	}
	gz, err := gzip.NewReader(bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	defer gz.Close()

	limited := io.LimitReader(gz, maxDecompressedSize+1)
	out, err := io.ReadAll(limited)
	if err != nil {
		return nil, err
	}
	if len(out) > maxDecompressedSize {
		return nil, fmt.Errorf("decompressed payload exceeds %d bytes", maxDecompressedSize)
	}
	return out, nil
}

func extractSemanticEvents(env *pb.RawBatchEnvelope, rawJSON []byte) ([]ExtractedEvent, error) {
	var wrapper rawBatchJSON
	if err := json.Unmarshal(rawJSON, &wrapper); err != nil {
		// Support raw JSON array payload too
		var arr []rawEventJSON
		if arrErr := json.Unmarshal(rawJSON, &arr); arrErr != nil {
			return nil, err
		}
		wrapper.Events = arr
	}

	baseTS := time.UnixMilli(env.ClientTsMs).UTC()
	if env.ClientTsMs <= 0 {
		baseTS = time.Now().UTC()
	}
	defaultHost, defaultPath := splitURL(env.PageUrl)

	out := make([]ExtractedEvent, 0, len(wrapper.Events))
	for _, ev := range wrapper.Events {
		normType := normalizeEventType(ev.EventType)
		if normType == "" {
			continue // skip bulky DOM snapshots (rrweb:2 / rrweb:3) — stored in MinIO
		}
		evTS := baseTS
		if ev.Timestamp != "" {
			if parsed, err := time.Parse(time.RFC3339Nano, ev.Timestamp); err == nil {
				evTS = parsed.UTC()
			}
		}

		host, path := defaultHost, defaultPath
		if u := stringField(ev.Data, "page_url"); u != "" {
			if h, p := splitURL(u); h != "" || p != "" {
				host, path = h, p
			}
		}

		elemText := stringField(ev.Data, "element_text")
		if len(elemText) > maxTextLen {
			elemText = elemText[:maxTextLen]
		}

		out = append(out, ExtractedEvent{
			SemanticEvent: envelope.SemanticEvent{
				ProjectID:   env.ProjectId,
				Date:        evTS.Format("2006-01-02"),
				TS:          evTS,
				SessionID:   env.SessionId,
				PageSeq:     uint16(env.PageSeq),
				EventType:   normType,
				URLPath:     path,
				URLHost:     host,
				DeviceType:  env.DeviceType,
				Selector:    stringField(ev.Data, "selector"),
				ElementText: elemText,
				X:           int16(floatField(ev.Data, "x")),
				Y:           int16(floatField(ev.Data, "y")),
				Value:       firstNonZero(floatField(ev.Data, "value"), floatField(ev.Data, "depth_percent")),
				Props:       extractStringProps(ev.Data),
				BatchSeq:    env.BatchSeq,
			},
			EventID:   ev.EventID,
			RelX:      float32(floatField(ev.Data, "rel_x")),
			RelY:      float32(floatField(ev.Data, "rel_y")),
			PageY:     uint32(firstNonZero(floatField(ev.Data, "page_y"), floatField(ev.Data, "y"))),
			ViewportW: uint16(floatField(ev.Data, "viewport_w")),
		})
	}
	return out, nil
}

func normalizeEventType(raw string) string {
	t := strings.ToLower(strings.TrimSpace(raw))
	if strings.HasPrefix(t, "rrweb:") {
		return "" // DOM snapshot / mutation stays in MinIO only
	}
	switch t {
	case "page_view", "click", "rage_click", "dead_click", "error_click",
		"excessive_scroll", "quick_back", "custom", "custom_event", "vital":
		if t == "custom_event" {
			return "custom"
		}
		return t
	case "javascript_error", "unhandled_rejection", "console_error", "error":
		return "error"
	case "scroll", "scroll_depth":
		return "scroll_depth"
	default:
		return ""
	}
}

func splitURL(raw string) (host, path string) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return "", ""
	}
	return strings.ToLower(u.Host), u.Path
}

func stringField(m map[string]any, key string) string {
	if m == nil {
		return ""
	}
	if v, ok := m[key].(string); ok {
		return v
	}
	return ""
}

func floatField(m map[string]any, key string) float64 {
	if m == nil {
		return 0
	}
	if v, ok := m[key].(float64); ok {
		return v
	}
	return 0
}

func firstNonZero(a, b float64) float64 {
	if a != 0 {
		return a
	}
	return b
}

func extractStringProps(m map[string]any) map[string]string {
	if len(m) == 0 {
		return nil
	}
	props := make(map[string]string)
	for k, v := range m {
		switch k {
		case "selector", "element_text", "page_url", "x", "y", "rel_x", "rel_y", "page_y", "viewport_w", "value", "depth_percent":
			continue
		}
		switch val := v.(type) {
		case string:
			if len(val) > maxTextLen {
				val = val[:maxTextLen]
			}
			props[k] = val
		case float64, bool:
			props[k] = fmt.Sprint(val)
		}
	}
	if len(props) == 0 {
		return nil
	}
	return props
}

func sendToDLQ(ctx context.Context, producer *kgo.Client, rec *kgo.Record, reason string) error {
	msg := dlqMessage{
		Service:    serviceName,
		Topic:      rec.Topic,
		Partition:  rec.Partition,
		Offset:     rec.Offset,
		Key:        string(rec.Key),
		Reason:     reason,
		FailedAt:   time.Now().UTC(),
		PayloadB64: base64.StdEncoding.EncodeToString(rec.Value),
	}
	dlqCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if err := kafka.ProduceJSON(dlqCtx, producer, topicDLQ, string(rec.Key), msg); err != nil {
		return err
	}
	metrics.KafkaProduced.WithLabelValues(topicDLQ).Inc()
	metrics.ConsumerLagErrors.WithLabelValues(serviceName).Inc()
	return nil
}

func getEnv(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func mustEnv(key string) string {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		log.Fatalf("missing required environment variable: %s", key)
	}
	return v
}