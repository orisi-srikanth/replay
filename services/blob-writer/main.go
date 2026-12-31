package main

import (
	"context"
	"encoding/base64"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/twmb/franz-go/pkg/kgo"
	"google.golang.org/protobuf/proto"

	"replay/pkg/envelope/pb"
	"replay/pkg/config"
	"replay/pkg/kafka"
	"replay/pkg/metrics"
	"replay/pkg/s3"
)

const (
	serviceName   = "blob-writer"
	consumerGroup = "blob-writer-v1"
	topicRaw      = "replay.raw.v1"
	topicDLQ      = "replay.dlq.v1"
	maxRetries    = 3
)

type blobConfig struct {
	addr         string
	kafkaBrokers []string
	minioEndpt   string
	minioAccess  string
	minioSecret  string
	minioBucket  string
	minioSSL     bool
}

type dlqMessage struct {
	Service   string    `json:"service"`
	Topic     string    `json:"topic"`
	Partition int32     `json:"partition"`
	Offset    int64     `json:"offset"`
	Key       string    `json:"key"`
	Reason    string    `json:"reason"`
	FailedAt  time.Time `json:"failed_at"`
	PayloadB64 string   `json:"payload_b64"`
}

func loadConfig() blobConfig {
	ssl, _ := strconv.ParseBool(getEnv("MINIO_USE_SSL", "false"))
	return blobConfig{
		addr:         getEnv("BLOB_WRITER_ADDR", ":8091"),
		kafkaBrokers: strings.Split(mustEnv("KAFKA_BROKERS"), ","),
		minioEndpt:   mustEnv("MINIO_ENDPOINT"),
		minioAccess:  mustEnv("MINIO_ACCESS_KEY"),
		minioSecret:  mustEnv("MINIO_SECRET_KEY"),
		minioBucket:  getEnv("MINIO_BUCKET", "replay-chunks"),
		minioSSL:     ssl,
	}
}

func main() {
	config.LoadDotEnv()
	cfg := loadConfig()

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	store, err := s3.New(cfg.minioEndpt, cfg.minioAccess, cfg.minioSecret, cfg.minioBucket, cfg.minioSSL)
	if err != nil {
		log.Fatalf("s3 init failed: %v", err)
	}

	consumer, err := kafka.NewConsumer(cfg.kafkaBrokers, consumerGroup, topicRaw)
	if err != nil {
		log.Fatalf("kafka consumer init failed: %v", err)
	}
	defer consumer.Close()

	dlqProducer, err := kafka.NewProducer(cfg.kafkaBrokers)
	if err != nil {
		log.Fatalf("dlq producer init failed: %v", err)
	}
	defer dlqProducer.Close()

	// Observability server (/healthz, /readyz, /metrics)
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

	srv := &http.Server{Addr: cfg.addr, Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	go func() {
		log.Printf("%s listening on %s (bucket=%s)", serviceName, cfg.addr, cfg.minioBucket)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("metrics server failed: %v", err)
		}
	}()

	// Main consume loop (at-least-once: commit offset ONLY after S3 write or DLQ write succeeds!)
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
			if err := processRecord(ctx, store, dlqProducer, rec); err != nil {
				log.Printf("record processing failed fatally (offset=%d): %v", rec.Offset, err)
				metrics.ConsumerLagErrors.WithLabelValues(serviceName).Inc()
				continue // do NOT commit so Kafka redelivers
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

func processRecord(ctx context.Context, store *s3.Client, dlqProducer *kgo.Client, rec *kgo.Record) error {
	var env pb.RawBatchEnvelope
	if err := proto.Unmarshal(rec.Value, &env); err != nil {
		return sendToDLQ(ctx, dlqProducer, rec, "protobuf_unmarshal_failed: "+err.Error())
	}
	if env.ProjectId == 0 || env.SessionId == "" || env.BatchSeq == 0 || len(env.Payload) == 0 {
		return sendToDLQ(ctx, dlqProducer, rec, "missing_required_envelope_fields")
	}

	key := buildObjectKey(&env)
	contentType := "application/octet-stream"
	if strings.EqualFold(env.PayloadEncoding, "gzip") {
		contentType = "application/gzip"
	}

	var lastErr error
	backoff := 200 * time.Millisecond
	for attempt := 1; attempt <= maxRetries; attempt++ {
		putCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
		err := store.PutBytes(putCtx, key, contentType, env.Payload)
		cancel()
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

	return sendToDLQ(ctx, dlqProducer, rec, fmt.Sprintf("s3_put_failed_after_%d_attempts: %v", maxRetries, lastErr))
}

func sendToDLQ(ctx context.Context, dlqProducer *kgo.Client, rec *kgo.Record, reason string) error {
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
	if err := kafka.ProduceJSON(dlqCtx, dlqProducer, topicDLQ, string(rec.Key), msg); err != nil {
		return err
	}
	metrics.KafkaProduced.WithLabelValues(topicDLQ).Inc()
	metrics.ConsumerLagErrors.WithLabelValues(serviceName).Inc()
	log.Printf("sent record to DLQ (session=%s offset=%d reason=%s)", string(rec.Key), rec.Offset, reason)
	return nil
}

// buildObjectKey produces a deterministic, idempotent, date-partitioned S3 key.
func buildObjectKey(env *pb.RawBatchEnvelope) string {
	ts := time.UnixMilli(env.ServerTsMs).UTC()
	if env.ServerTsMs <= 0 {
		ts = time.Now().UTC()
	}
	ext := "bin"
	if strings.EqualFold(env.PayloadEncoding, "gzip") {
		ext = "bin.gz"
	}
	return fmt.Sprintf(
		"raw/%d/%04d/%02d/%02d/%s/p%05d_b%08d.%s",
		env.ProjectId,
		ts.Year(),
		ts.Month(),
		ts.Day(),
		env.SessionId,
		env.PageSeq,
		env.BatchSeq,
		ext,
	)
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