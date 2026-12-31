package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/ClickHouse/clickhouse-go/v2"
	"github.com/google/uuid"
	"github.com/twmb/franz-go/pkg/kgo"

	"replay/pkg/envelope"
	"replay/pkg/config"
	"replay/pkg/kafka"
	"replay/pkg/metrics"
)

const (
	serviceName   = "clickhouse-sink"
	consumerGroup = "clickhouse-sink-v1"
	topicEvents   = "replay.events.v1"
	topicDLQ      = "replay.dlq.v1"
	maxRetries    = 3
)

type ExtractedEvent struct {
	envelope.SemanticEvent
	EventID   string  `json:"event_id,omitempty"`
	RelX      float32 `json:"rel_x,omitempty"`
	RelY      float32 `json:"rel_y,omitempty"`
	PageY     uint32  `json:"page_y,omitempty"`
	ViewportW uint16  `json:"viewport_w,omitempty"`
}

type sinkConfig struct {
	addr          string
	kafkaBrokers  []string
	chAddr        string
	chDatabase    string
	chUser        string
	chPassword    string
	batchSize     int
	flushInterval time.Duration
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

func loadConfig() sinkConfig {
	batchSize, err := strconv.Atoi(getEnv("CLICKHOUSE_BATCH_SIZE", "50000"))
	if err != nil || batchSize <= 0 {
		batchSize = 50000
	}
	flushMs, err := strconv.Atoi(getEnv("CLICKHOUSE_FLUSH_INTERVAL_MS", "2000"))
	if err != nil || flushMs <= 0 {
		flushMs = 2000
	}
	return sinkConfig{
		addr:          getEnv("CLICKHOUSE_SINK_ADDR", ":8093"),
		kafkaBrokers:  strings.Split(mustEnv("KAFKA_BROKERS"), ","),
		chAddr:        getEnv("CLICKHOUSE_ADDR", "localhost:9009"),
		chDatabase:    getEnv("CLICKHOUSE_DB", "replay_analytics"),
		chUser:        getEnv("CLICKHOUSE_USER", "default"),
		chPassword:    strings.TrimSpace(os.Getenv("CLICKHOUSE_PASSWORD")),
		batchSize:     batchSize,
		flushInterval: time.Duration(flushMs) * time.Millisecond,
	}
}

func main() {
	config.LoadDotEnv()
	cfg := loadConfig()

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	conn, err := clickhouse.Open(&clickhouse.Options{
		Addr: []string{cfg.chAddr},
		Auth: clickhouse.Auth{
			Database: cfg.chDatabase,
			Username: cfg.chUser,
			Password: cfg.chPassword,
		},
		DialTimeout: 5 * time.Second,
	})
	if err != nil {
		log.Fatalf("clickhouse open failed: %v", err)
	}
	defer conn.Close()

	consumer, err := kafka.NewConsumer(cfg.kafkaBrokers, consumerGroup, topicEvents)
	if err != nil {
		log.Fatalf("kafka consumer init failed: %v", err)
	}
	defer consumer.Close()

	dlqProducer, err := kafka.NewProducer(cfg.kafkaBrokers)
	if err != nil {
		log.Fatalf("dlq producer init failed: %v", err)
	}
	defer dlqProducer.Close()

	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		if err := conn.Ping(r.Context()); err != nil {
			http.Error(w, "clickhouse unavailable", http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"status":"ready"}`))
	})
	mux.Handle("GET /metrics", metrics.Handler())

	srv := &http.Server{Addr: cfg.addr, Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	go func() {
		log.Printf("%s listening on %s (ch=%s db=%s batch=%d)", serviceName, cfg.addr, cfg.chAddr, cfg.chDatabase, cfg.batchSize)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("metrics server failed: %v", err)
		}
	}()

	buffer := make([]ExtractedEvent, 0, cfg.batchSize)
	records := make([]*kgo.Record, 0, cfg.batchSize)
	seen := make(map[string]struct{}, cfg.batchSize)
	lastFlush := time.Now()

	flush := func(flushCtx context.Context) error {
		if len(records) == 0 {
			return nil
		}
		if err := insertWithRetry(flushCtx, conn, buffer); err != nil {
			metrics.ConsumerLagErrors.WithLabelValues(serviceName).Inc()
			return err
		}
		if err := consumer.CommitRecords(flushCtx, records...); err != nil && flushCtx.Err() == nil {
			log.Printf("offset commit failed: %v", err)
		}
		log.Printf("flushed %d events to ClickHouse", len(buffer))
		buffer = buffer[:0]
		records = records[:0]
		clear(seen)
		lastFlush = time.Now()
		return nil
	}

	for ctx.Err() == nil {
		pollCtx, cancel := context.WithTimeout(ctx, cfg.flushInterval)
		fetches := consumer.PollFetches(pollCtx)
		cancel()

		if ctx.Err() != nil {
			break
		}
		if errs := fetches.Errors(); len(errs) > 0 {
			for _, fe := range errs {
				if fe.Err != context.DeadlineExceeded {
					log.Printf("fetch error (topic=%s part=%d): %v", fe.Topic, fe.Partition, fe.Err)
				}
			}
		}

		iter := fetches.RecordIter()
		for !iter.Done() {
			rec := iter.Next()
			var ev ExtractedEvent
			if err := json.Unmarshal(rec.Value, &ev); err != nil || ev.ProjectID == 0 || ev.SessionID == "" {
				if dlqErr := sendToDLQ(ctx, dlqProducer, rec, "invalid_event_json"); dlqErr == nil {
					_ = consumer.CommitRecords(ctx, rec)
				}
				continue
			}

			key := dedupeKey(&ev)
			if _, dup := seen[key]; !dup {
				seen[key] = struct{}{}
				buffer = append(buffer, ev)
			}
			records = append(records, rec)

			if len(buffer) >= cfg.batchSize {
				if err := flush(ctx); err != nil {
					log.Printf("batch flush failed (will retry): %v", err)
				}
			}
		}

		if len(records) > 0 && time.Since(lastFlush) >= cfg.flushInterval {
			if err := flush(ctx); err != nil {
				log.Printf("timed flush failed (will retry): %v", err)
			}
		}
	}

	// Graceful drain of buffered events
	if len(records) > 0 {
		drainCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		if err := flush(drainCtx); err != nil {
			log.Printf("shutdown flush failed: %v", err)
		}
		cancel()
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = srv.Shutdown(shutdownCtx)
}

func insertWithRetry(ctx context.Context, conn clickhouse.Conn, events []ExtractedEvent) error {
	var lastErr error
	backoff := 250 * time.Millisecond
	for attempt := 1; attempt <= maxRetries; attempt++ {
		err := insertBatch(ctx, conn, events)
		if err == nil {
			return nil
		}
		lastErr = err
		if attempt < maxRetries {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(backoff):
				backoff *= 2
			}
		}
	}
	return fmt.Errorf("clickhouse insert failed after %d attempts: %w", maxRetries, lastErr)
}

func insertBatch(ctx context.Context, conn clickhouse.Conn, events []ExtractedEvent) error {
	if len(events) == 0 {
		return nil
	}
	evBatch, err := conn.PrepareBatch(ctx, `
		INSERT INTO events (
			project_id, date, ts, session_id, page_seq, event_type,
			url_path, url_host, device_type, selector, element_text,
			x, y, value, props, batch_seq, event_id
		)
	`)
	if err != nil {
		return err
	}

	heatmaps := make([]ExtractedEvent, 0, len(events)/4)
	for _, ev := range events {
		sid := parseUUIDOrNil(ev.SessionID)
		eid := parseUUIDOrNil(ev.EventID)
		ts := ev.TS.UTC()
		if ts.IsZero() {
			ts = time.Now().UTC()
		}
		date := time.Date(ts.Year(), ts.Month(), ts.Day(), 0, 0, 0, 0, time.UTC)
		props := ev.Props
		if props == nil {
			props = map[string]string{}
		}
		if err := evBatch.Append(
			ev.ProjectID, date, ts, sid, ev.PageSeq, ev.EventType,
			ev.URLPath, ev.URLHost, ev.DeviceType, ev.Selector, ev.ElementText,
			ev.X, ev.Y, ev.Value, props, ev.BatchSeq, eid,
		); err != nil {
			return err
		}
		if isHeatmapEvent(ev.EventType) {
			heatmaps = append(heatmaps, ev)
		}
	}
	if err := evBatch.Send(); err != nil {
		return err
	}

	if len(heatmaps) == 0 {
		return nil
	}
	hmBatch, err := conn.PrepareBatch(ctx, `
		INSERT INTO heatmap_clicks (
			project_id, date, url_path, device_type, selector,
			rel_x, rel_y, page_x, page_y, viewport_w,
			session_id, batch_seq, event_id
		)
	`)
	if err != nil {
		return err
	}
	for _, ev := range heatmaps {
		ts := ev.TS.UTC()
		if ts.IsZero() {
			ts = time.Now().UTC()
		}
		date := time.Date(ts.Year(), ts.Month(), ts.Day(), 0, 0, 0, 0, time.UTC)
		pageX := uint16(0)
		if ev.X > 0 {
			pageX = uint16(ev.X)
		}
		pageY := ev.PageY
		if pageY == 0 && ev.Y > 0 {
			pageY = uint32(ev.Y)
		}
		if err := hmBatch.Append(
			ev.ProjectID, date, ev.URLPath, ev.DeviceType, ev.Selector,
			ev.RelX, ev.RelY, pageX, pageY, ev.ViewportW,
			parseUUIDOrNil(ev.SessionID), ev.BatchSeq, parseUUIDOrNil(ev.EventID),
		); err != nil {
			return err
		}
	}
	return hmBatch.Send()
}

func dedupeKey(ev *ExtractedEvent) string {
	return fmt.Sprintf("%s:%d:%d:%s:%d:%s", ev.SessionID, ev.PageSeq, ev.BatchSeq, ev.EventType, ev.TS.UnixMilli(), ev.EventID)
}

func isHeatmapEvent(eventType string) bool {
	switch eventType {
	case "click", "rage_click", "dead_click", "error_click":
		return true
	default:
		return false
	}
}

func parseUUIDOrNil(raw string) uuid.UUID {
	id, err := uuid.Parse(strings.TrimSpace(raw))
	if err != nil {
		return uuid.Nil
	}
	return id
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