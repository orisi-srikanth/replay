package main

import (
	"context"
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
	"github.com/jackc/pgx/v5/pgxpool"

	"replay/pkg/config"
	"replay/pkg/kafka"
	"replay/pkg/metrics"
	"replay/pkg/s3"
)

const (
	serviceName   = "delete-worker"
	consumerGroup = "delete-worker-v1"
	topicDeletes  = "replay.deletes.v1"
)

type DeleteCommand struct {
	RequestID   int64  `json:"request_id"`
	ProjectID   uint32 `json:"project_id"`
	SubjectType string `json:"subject_type"` // session | user | visitor | project
	SubjectID   string `json:"subject_id"`
}

func main() {
	config.LoadDotEnv()
	addr := getEnv("DELETE_WORKER_ADDR", ":8096")
	brokers := strings.Split(mustEnv("KAFKA_BROKERS"), ",")
	pgURL := mustEnv("POSTGRES_URL")
	chAddr := getEnv("CLICKHOUSE_ADDR", "localhost:9009")
	chDB := getEnv("CLICKHOUSE_DB", "replay_analytics")
	chUser := getEnv("CLICKHOUSE_USER", "default")
	chPass := strings.TrimSpace(os.Getenv("CLICKHOUSE_PASSWORD"))
	minioEndpt := mustEnv("MINIO_ENDPOINT")
	minioAccess := mustEnv("MINIO_ACCESS_KEY")
	minioSecret := mustEnv("MINIO_SECRET_KEY")
	minioBucket := getEnv("MINIO_BUCKET", "replay-chunks")
	minioSSL, _ := strconv.ParseBool(getEnv("MINIO_USE_SSL", "false"))

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	pg, err := pgxpool.New(ctx, pgURL)
	if err != nil {
		log.Fatalf("postgres init failed: %v", err)
	}
	defer pg.Close()

	conn, err := clickhouse.Open(&clickhouse.Options{
		Addr:        []string{chAddr},
		Auth:        clickhouse.Auth{Database: chDB, Username: chUser, Password: chPass},
		DialTimeout: 5 * time.Second,
	})
	if err != nil {
		log.Fatalf("clickhouse open failed: %v", err)
	}
	defer conn.Close()

	store, err := s3.New(minioEndpt, minioAccess, minioSecret, minioBucket, minioSSL)
	if err != nil {
		log.Fatalf("s3 init failed: %v", err)
	}

	consumer, err := kafka.NewConsumer(brokers, consumerGroup, topicDeletes)
	if err != nil {
		log.Fatalf("kafka consumer init failed: %v", err)
	}
	defer consumer.Close()

	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		if err := pg.Ping(r.Context()); err != nil {
			http.Error(w, "postgres unavailable", http.StatusServiceUnavailable)
			return
		}
		if err := conn.Ping(r.Context()); err != nil {
			http.Error(w, "clickhouse unavailable", http.StatusServiceUnavailable)
			return
		}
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
			var cmd DeleteCommand
			if err := json.Unmarshal(rec.Value, &cmd); err != nil || cmd.ProjectID == 0 || cmd.SubjectType == "" {
				_ = consumer.CommitRecords(ctx, rec)
				continue
			}
			markStatus(ctx, pg, cmd.RequestID, "processing", false)
			if err := executeDelete(ctx, conn, store, cmd); err != nil {
				log.Printf("delete failed (req=%d type=%s): %v", cmd.RequestID, cmd.SubjectType, err)
				markStatus(ctx, pg, cmd.RequestID, "failed", false)
				metrics.ConsumerLagErrors.WithLabelValues(serviceName).Inc()
				continue
			}
			markStatus(ctx, pg, cmd.RequestID, "completed", true)
			_ = consumer.CommitRecords(ctx, rec)
		}
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = srv.Shutdown(shutdownCtx)
}

func executeDelete(ctx context.Context, conn clickhouse.Conn, store *s3.Client, cmd DeleteCommand) error {
	switch cmd.SubjectType {
	case "project":
		if err := deleteByPrefix(ctx, store, fmt.Sprintf("raw/%d/", cmd.ProjectID)); err != nil {
			return err
		}
		if err := deleteByPrefix(ctx, store, fmt.Sprintf("sessions/%d/", cmd.ProjectID)); err != nil {
			return err
		}
		for _, tbl := range []string{"events", "heatmap_clicks", "sessions"} {
			if err := conn.Exec(ctx, fmt.Sprintf("ALTER TABLE %s DELETE WHERE project_id = ?", tbl), cmd.ProjectID); err != nil {
				return err
			}
		}
		return nil

	case "session":
		sid, err := uuid.Parse(cmd.SubjectID)
		if err != nil {
			return fmt.Errorf("invalid session UUID: %w", err)
		}
		if err := deleteSessionObjects(ctx, store, cmd.ProjectID, sid.String()); err != nil {
			return err
		}
		for _, tbl := range []string{"events", "heatmap_clicks", "sessions"} {
			if err := conn.Exec(ctx, fmt.Sprintf("ALTER TABLE %s DELETE WHERE project_id = ? AND session_id = ?", tbl), cmd.ProjectID, sid); err != nil {
				return err
			}
		}
		return nil

	case "user", "visitor":
		sessions, err := findMatchingSessions(ctx, conn, cmd)
		if err != nil {
			return err
		}
		for _, sid := range sessions {
			if err := deleteSessionObjects(ctx, store, cmd.ProjectID, sid.String()); err != nil {
				return err
			}
			for _, tbl := range []string{"events", "heatmap_clicks", "sessions"} {
				if err := conn.Exec(ctx, fmt.Sprintf("ALTER TABLE %s DELETE WHERE project_id = ? AND session_id = ?", tbl), cmd.ProjectID, sid); err != nil {
					return err
				}
			}
		}
		return nil

	default:
		return fmt.Errorf("unsupported subject_type: %s", cmd.SubjectType)
	}
}

func findMatchingSessions(ctx context.Context, conn clickhouse.Conn, cmd DeleteCommand) ([]uuid.UUID, error) {
	var query string
	var arg any
	if cmd.SubjectType == "user" {
		query = "SELECT DISTINCT session_id FROM sessions WHERE project_id = ? AND user_id_hash = ?"
		arg = cmd.SubjectID
	} else {
		vid, err := uuid.Parse(cmd.SubjectID)
		if err != nil {
			return nil, fmt.Errorf("invalid visitor UUID: %w", err)
		}
		query = "SELECT DISTINCT session_id FROM sessions WHERE project_id = ? AND visitor_id = ?"
		arg = vid
	}
	rows, err := conn.Query(ctx, query, cmd.ProjectID, arg)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	ids := make([]uuid.UUID, 0)
	for rows.Next() {
		var sid uuid.UUID
		if err := rows.Scan(&sid); err != nil {
			return nil, err
		}
		ids = append(ids, sid)
	}
	return ids, rows.Err()
}

func deleteSessionObjects(ctx context.Context, store *s3.Client, projectID uint32, sessionID string) error {
	for _, root := range []string{fmt.Sprintf("raw/%d/", projectID), fmt.Sprintf("sessions/%d/", projectID)} {
		keys, err := store.ListKeys(ctx, root)
		if err != nil {
			return err
		}
		matched := make([]string, 0)
		for _, k := range keys {
			if strings.Contains(k, sessionID) {
				matched = append(matched, k)
			}
		}
		if err := store.DeleteKeys(ctx, matched); err != nil {
			return err
		}
	}
	return nil
}

func deleteByPrefix(ctx context.Context, store *s3.Client, prefix string) error {
	keys, err := store.ListKeys(ctx, prefix)
	if err != nil {
		return err
	}
	return store.DeleteKeys(ctx, keys)
}

func markStatus(ctx context.Context, pg *pgxpool.Pool, requestID int64, status string, complete bool) {
	if requestID <= 0 {
		return
	}
	if complete {
		_, _ = pg.Exec(ctx, `UPDATE deletion_requests SET status = $1, completed_at = now() WHERE id = $2`, status, requestID)
	} else {
		_, _ = pg.Exec(ctx, `UPDATE deletion_requests SET status = $1 WHERE id = $2`, status, requestID)
	}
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