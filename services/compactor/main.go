package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/signal"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"

	"replay/pkg/envelope"
	"replay/pkg/config"
	"replay/pkg/kafka"
	"replay/pkg/metrics"
	"replay/pkg/s3"
)

const (
	serviceName   = "compactor"
	consumerGroup = "compactor-v1"
	topicClosed   = "replay.session-closed.v1"
)

func main() {
	config.LoadDotEnv()
	addr := getEnv("COMPACTOR_ADDR", ":8095")
	brokers := strings.Split(mustEnv("KAFKA_BROKERS"), ",")
	minioEndpt := mustEnv("MINIO_ENDPOINT")
	minioAccess := mustEnv("MINIO_ACCESS_KEY")
	minioSecret := mustEnv("MINIO_SECRET_KEY")
	minioBucket := getEnv("MINIO_BUCKET", "replay-chunks")
	minioSSL, _ := strconv.ParseBool(getEnv("MINIO_USE_SSL", "false"))

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	store, err := s3.New(minioEndpt, minioAccess, minioSecret, minioBucket, minioSSL)
	if err != nil {
		log.Fatalf("s3 init failed: %v", err)
	}

	consumer, err := kafka.NewConsumer(brokers, consumerGroup, topicClosed)
	if err != nil {
		log.Fatalf("kafka consumer init failed: %v", err)
	}
	defer consumer.Close()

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
		iter := fetches.RecordIter()
		for !iter.Done() {
			rec := iter.Next()
			var closed envelope.SessionClosed
			if err := json.Unmarshal(rec.Value, &closed); err != nil || closed.ProjectID == 0 || closed.SessionID == "" {
				_ = consumer.CommitRecords(ctx, rec)
				continue
			}
			if err := compactSession(ctx, store, closed); err != nil {
				log.Printf("compact failed (session=%s): %v", closed.SessionID, err)
				metrics.ConsumerLagErrors.WithLabelValues(serviceName).Inc()
				continue
			}
			if err := consumer.CommitRecords(ctx, rec); err != nil && ctx.Err() == nil {
				log.Printf("offset commit failed: %v", err)
			}
		}
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = srv.Shutdown(shutdownCtx)
}

func compactSession(ctx context.Context, store *s3.Client, closed envelope.SessionClosed) error {
	ref := closed.ClosedAt.UTC()
	if ref.IsZero() {
		ref = time.Now().UTC()
	}
	// Check both closed UTC day and previous day (in case session spanned midnight)
	rawKeys := make([]string, 0)
	for _, day := range []time.Time{ref, ref.AddDate(0, 0, -1)} {
		prefix := fmt.Sprintf("raw/%d/%04d/%02d/%02d/%s/", closed.ProjectID, day.Year(), day.Month(), day.Day(), closed.SessionID)
		found, err := store.ListKeys(ctx, prefix)
		if err != nil {
			return err
		}
		rawKeys = append(rawKeys, found...)
	}
	if len(rawKeys) == 0 {
		return nil // idempotent no-op if already compacted
	}
	sort.Strings(rawKeys)

	var mergedBuf bytes.Buffer
	gw := gzip.NewWriter(&mergedBuf)
	for _, key := range rawKeys {
		data, err := store.GetBytes(ctx, key)
		if err != nil {
			return err
		}
		if strings.HasSuffix(key, ".gz") {
			gr, err := gzip.NewReader(bytes.NewReader(data))
			if err != nil {
				return err
			}
			if _, err := io.Copy(gw, gr); err != nil {
				_ = gr.Close()
				return err
			}
			_ = gr.Close()
		} else {
			if _, err := gw.Write(data); err != nil {
				return err
			}
		}
		_, _ = gw.Write([]byte("\n"))
	}
	if err := gw.Close(); err != nil {
		return err
	}

	outKey := mergedChunkKey(closed.ProjectID, ref, closed.SessionID)
	if err := store.PutBytes(ctx, outKey, "application/gzip", mergedBuf.Bytes()); err != nil {
		return err
	}
	// Delete raw per-batch chunks ONLY after merged upload succeeds
	return store.DeleteKeys(ctx, rawKeys)
}

func mergedChunkKey(projectID uint32, ts time.Time, sessionID string) string {
	ts = ts.UTC()
	return fmt.Sprintf("sessions/%d/%04d/%02d/%02d/%s.chunk.gz", projectID, ts.Year(), ts.Month(), ts.Day(), sessionID)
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