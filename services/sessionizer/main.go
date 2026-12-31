package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"math"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/ClickHouse/clickhouse-go/v2"
	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"
	"github.com/twmb/franz-go/pkg/kgo"

	"replay/pkg/envelope"
	"replay/pkg/config"
	"replay/pkg/kafka"
	"replay/pkg/metrics"
)

const (
	serviceName   = "sessionizer"
	consumerGroup = "sessionizer-v1"
	topicEvents   = "replay.events.v1"
	topicClosed   = "replay.session-closed.v1"

	idleTimeout   = 30 * time.Minute
	sessionTTL    = 35 * time.Minute
	sweepInterval = 15 * time.Second
	sweepBatch    = 500
	idleIndexKey  = "sess:idle"
)

type ExtractedEvent struct {
	envelope.SemanticEvent
	EventID string `json:"event_id,omitempty"`
}

type sessionState struct {
	SessionID        string
	ProjectID        uint32
	StartedAtMs      int64
	LastEventAtMs    int64
	EntryURL         string
	ExitURL          string
	DeviceType       string
	PageCount        uint16
	ClickCount       uint32
	RageClicks       uint16
	DeadClicks       uint16
	ErrorClicks      uint16
	ErrorCount       uint16
	QuickBacks       uint16
	ExcessiveScrolls uint16
	Version          uint64
}

func main() {
	config.LoadDotEnv()
	addr := getEnv("SESSIONIZER_ADDR", ":8094")
	brokers := strings.Split(mustEnv("KAFKA_BROKERS"), ",")
	redisAddr := getEnv("REDIS_ADDR", "localhost:6379")
	redisPass := mustEnv("REDIS_PASSWORD")
	chAddr := getEnv("CLICKHOUSE_ADDR", "localhost:9009")
	chDB := getEnv("CLICKHOUSE_DB", "replay_analytics")
	chUser := getEnv("CLICKHOUSE_USER", "default")
	chPass := strings.TrimSpace(os.Getenv("CLICKHOUSE_PASSWORD"))

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	rdb := redis.NewClient(&redis.Options{Addr: redisAddr, Password: redisPass})
	defer rdb.Close()

	conn, err := clickhouse.Open(&clickhouse.Options{
		Addr:        []string{chAddr},
		Auth:        clickhouse.Auth{Database: chDB, Username: chUser, Password: chPass},
		DialTimeout: 5 * time.Second,
	})
	if err != nil {
		log.Fatalf("clickhouse open failed: %v", err)
	}
	defer conn.Close()

	consumer, err := kafka.NewConsumer(brokers, consumerGroup, topicEvents)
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
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		if err := rdb.Ping(r.Context()).Err(); err != nil {
			http.Error(w, "redis unavailable", http.StatusServiceUnavailable)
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

	go func() {
		ticker := time.NewTicker(sweepInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				sweepIdleSessions(ctx, rdb, conn, producer)
			}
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
			var ev ExtractedEvent
			if err := json.Unmarshal(rec.Value, &ev); err != nil || ev.ProjectID == 0 || ev.SessionID == "" {
				_ = consumer.CommitRecords(ctx, rec)
				continue
			}
			if err := applyEvent(ctx, rdb, conn, producer, &ev); err != nil {
				log.Printf("apply event failed (session=%s): %v", ev.SessionID, err)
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

func applyEvent(ctx context.Context, rdb *redis.Client, conn clickhouse.Conn, producer *kgo.Client, ev *ExtractedEvent) error {
	evTS := ev.TS.UTC()
	if evTS.IsZero() {
		evTS = time.Now().UTC()
	}
	evMs := evTS.UnixMilli()
	key := "sess:" + ev.SessionID

	if existingLast, _ := rdb.HGet(ctx, key, "last_event_at_ms").Int64(); existingLast > 0 && isDifferentUTCDay(existingLast, evMs) {
		if st, err := loadSessionState(ctx, rdb, ev.SessionID); err == nil {
			if err := closeSession(ctx, rdb, conn, producer, st, "midnight_utc"); err != nil {
				return err
			}
		}
	}

	pipe := rdb.Pipeline()
	pipe.HSetNX(ctx, key, "project_id", ev.ProjectID)
	pipe.HSetNX(ctx, key, "started_at_ms", evMs)
	if ev.URLPath != "" {
		pipe.HSetNX(ctx, key, "entry_url", ev.URLPath)
		pipe.HSet(ctx, key, "exit_url", ev.URLPath)
	}
	if ev.DeviceType != "" {
		pipe.HSetNX(ctx, key, "device_type", ev.DeviceType)
	}
	pipe.HSet(ctx, key, "last_event_at_ms", evMs)
	verCmd := pipe.HIncrBy(ctx, key, "version", 1)

	switch ev.EventType {
	case "page_view":
		pipe.HIncrBy(ctx, key, "page_count", 1)
	case "click":
		pipe.HIncrBy(ctx, key, "click_count", 1)
	case "rage_click":
		pipe.HIncrBy(ctx, key, "click_count", 1)
		pipe.HIncrBy(ctx, key, "rage_clicks", 1)
	case "dead_click":
		pipe.HIncrBy(ctx, key, "click_count", 1)
		pipe.HIncrBy(ctx, key, "dead_clicks", 1)
	case "error_click":
		pipe.HIncrBy(ctx, key, "click_count", 1)
		pipe.HIncrBy(ctx, key, "error_clicks", 1)
	case "error":
		pipe.HIncrBy(ctx, key, "error_count", 1)
	case "quick_back":
		pipe.HIncrBy(ctx, key, "quick_backs", 1)
	case "excessive_scroll":
		pipe.HIncrBy(ctx, key, "excessive_scrolls", 1)
	}

	pipe.Expire(ctx, key, sessionTTL)
	pipe.ZAdd(ctx, idleIndexKey, redis.Z{Score: float64(evMs), Member: ev.SessionID})

	if _, err := pipe.Exec(ctx); err != nil {
		return err
	}

	if ev.EventType == "page_view" || verCmd.Val()%10 == 0 {
		if st, err := loadSessionState(ctx, rdb, ev.SessionID); err == nil {
			_ = upsertSessionRow(ctx, conn, st, false)
		}
	}
	return nil
}

func sweepIdleSessions(ctx context.Context, rdb *redis.Client, conn clickhouse.Conn, producer *kgo.Client) {
	cutoff := float64(time.Now().UTC().Add(-idleTimeout).UnixMilli())
	ids, err := rdb.ZRangeByScore(ctx, idleIndexKey, &redis.ZRangeBy{
		Min:   "-inf",
		Max:   fmt.Sprintf("%.0f", cutoff),
		Count: sweepBatch,
	}).Result()
	if err != nil || len(ids) == 0 {
		return
	}
	for _, sid := range ids {
		if ctx.Err() != nil {
			return
		}
		st, err := loadSessionState(ctx, rdb, sid)
		if err != nil {
			_ = rdb.ZRem(ctx, idleIndexKey, sid).Err()
			continue
		}
		if err := closeSession(ctx, rdb, conn, producer, st, "idle_timeout"); err != nil {
			log.Printf("close session failed (session=%s): %v", sid, err)
			metrics.ConsumerLagErrors.WithLabelValues(serviceName).Inc()
		}
	}
}

func closeSession(ctx context.Context, rdb *redis.Client, conn clickhouse.Conn, producer *kgo.Client, st *sessionState, reason string) error {
	st.Version++
	if err := upsertSessionRow(ctx, conn, st, true); err != nil {
		return err
	}
	closed := envelope.SessionClosed{
		ProjectID: st.ProjectID,
		SessionID: st.SessionID,
		ClosedAt:  time.Now().UTC(),
		Reason:    reason,
	}
	pubCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	err := kafka.ProduceJSON(pubCtx, producer, topicClosed, st.SessionID, closed)
	cancel()
	if err != nil {
		return err
	}
	metrics.KafkaProduced.WithLabelValues(topicClosed).Inc()
	_ = rdb.Del(ctx, "sess:"+st.SessionID).Err()
	_ = rdb.ZRem(ctx, idleIndexKey, st.SessionID).Err()
	return nil
}

func loadSessionState(ctx context.Context, rdb *redis.Client, sid string) (*sessionState, error) {
	m, err := rdb.HGetAll(ctx, "sess:"+sid).Result()
	if err != nil || len(m) == 0 {
		return nil, fmt.Errorf("session not found: %s", sid)
	}
	parseU64 := func(k string) uint64 { v, _ := strconv.ParseUint(m[k], 10, 64); return v }
	parseI64 := func(k string) int64 { v, _ := strconv.ParseInt(m[k], 10, 64); return v }
	return &sessionState{
		SessionID:        sid,
		ProjectID:        uint32(parseU64("project_id")),
		StartedAtMs:      parseI64("started_at_ms"),
		LastEventAtMs:    parseI64("last_event_at_ms"),
		EntryURL:         m["entry_url"],
		ExitURL:          m["exit_url"],
		DeviceType:       m["device_type"],
		PageCount:        uint16(parseU64("page_count")),
		ClickCount:       uint32(parseU64("click_count")),
		RageClicks:       uint16(parseU64("rage_clicks")),
		DeadClicks:       uint16(parseU64("dead_clicks")),
		ErrorClicks:      uint16(parseU64("error_clicks")),
		ErrorCount:       uint16(parseU64("error_count")),
		QuickBacks:       uint16(parseU64("quick_backs")),
		ExcessiveScrolls: uint16(parseU64("excessive_scrolls")),
		Version:          parseU64("version"),
	}, nil
}

func upsertSessionRow(ctx context.Context, conn clickhouse.Conn, st *sessionState, closed bool) error {
	sid, err := uuid.Parse(st.SessionID)
	if err != nil {
		return err
	}
	started := time.UnixMilli(st.StartedAtMs).UTC()
	ended := time.UnixMilli(st.LastEventAtMs).UTC()
	if ended.Before(started) {
		ended = started
	}
	durationMs := uint32(ended.Sub(started).Milliseconds())
	date := time.Date(started.Year(), started.Month(), started.Day(), 0, 0, 0, 0, time.UTC)
	isClosed := uint8(0)
	if closed {
		isClosed = 1
	}
	score := computeFrustration(st.RageClicks, st.DeadClicks, st.ErrorClicks, st.QuickBacks, st.ExcessiveScrolls, durationMs)

	return conn.Exec(ctx, `
		INSERT INTO sessions (
			project_id, date, session_id, started_at, ended_at, duration_ms, active_ms,
			page_count, click_count, entry_url, exit_url, device_type,
			rage_clicks, dead_clicks, error_clicks, error_count, quick_backs, excessive_scrolls,
			frustration, is_closed, version
		) VALUES (
			?, ?, ?, ?, ?, ?, ?,
			?, ?, ?, ?, ?,
			?, ?, ?, ?, ?, ?,
			?, ?, ?
		)
	`,
		st.ProjectID, date, sid, started, ended, durationMs, durationMs,
		st.PageCount, st.ClickCount, st.EntryURL, st.ExitURL, st.DeviceType,
		st.RageClicks, st.DeadClicks, st.ErrorClicks, st.ErrorCount, st.QuickBacks, st.ExcessiveScrolls,
		score, isClosed, st.Version,
	)
}

func computeFrustration(rage, dead, errClicks, quickBack, excessScroll uint16, activeMs uint32) float32 {
	weighted := float64(rage)*3.0 +
		float64(dead)*1.0 +
		float64(errClicks)*2.0 +
		float64(quickBack)*1.5 +
		float64(excessScroll)*1.0
	activeMin := math.Max(1.0, float64(activeMs)/60000.0)
	return float32(math.Round((weighted/activeMin)*100) / 100)
}

func isDifferentUTCDay(aMs, bMs int64) bool {
	a := time.UnixMilli(aMs).UTC()
	b := time.UnixMilli(bMs).UTC()
	return a.Year() != b.Year() || a.Month() != b.Month() || a.Day() != b.Day()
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