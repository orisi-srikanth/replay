package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
	"github.com/twmb/franz-go/pkg/kgo"
	"google.golang.org/protobuf/proto"

	"replay/pkg/config"
	"replay/pkg/envelope/pb"
	"replay/pkg/kafka"
	"replay/pkg/metrics"
)

const (
	topicRaw         = "replay.raw.v1"
	maxBodyBytes     = 1 << 20 // 1 MB compressed limit
	maxSDKErrorBytes = 64 << 10
	rateLimitPerSec  = 2000
	maxPastAge       = 24 * time.Hour
	maxFutureSkew    = 5 * time.Minute
	maxSchemaVersion = 1
)

func main() {
	cfg := config.Load()

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	pg, err := pgxpool.New(ctx, cfg.PostgresURL)
	if err != nil {
		log.Fatalf("postgres init failed: %v", err)
	}
	defer pg.Close()

	rdb := redis.NewClient(&redis.Options{
		Addr:     cfg.RedisAddr,
		Password: cfg.RedisPassword,
	})
	defer rdb.Close()

	spoolDir := strings.TrimSpace(os.Getenv("SPOOL_DIR"))
	if spoolDir == "" {
		spoolDir = "./spool"
	}
	spool, err := NewDiskSpool(spoolDir, defaultSpoolMaxBytes)
	if err != nil {
		log.Fatalf("disk spool init failed: %v", err)
	}

	geo := NewGeoResolver(os.Getenv("GEOIP_DB_PATH"))
	defer geo.Close()

	producer, err := kafka.NewProducer(cfg.KafkaBrokers)
	if err != nil {
		log.Fatalf("kafka init failed: %v", err)
	}
	defer func() {
		flushCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = producer.Flush(flushCtx)
		producer.Close()
	}()

	spool.StartReplay(ctx, producer)

	cache := NewProjectCache(pg)
	cache.Start(ctx)

	mux := http.NewServeMux()

	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})

	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, _ *http.Request) {
		if !cache.Ready() {
			http.Error(w, "project cache not ready", http.StatusServiceUnavailable)
			return
		}
		if spool.IsFull() {
			http.Error(w, "disk spool above 80% capacity", http.StatusServiceUnavailable)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"status":"ready"}`))
	})

	mux.Handle("GET /metrics", metrics.Handler())

	mux.HandleFunc("GET /v1/config/{project_key}", func(w http.ResponseWriter, r *http.Request) {
		key := strings.TrimSpace(r.PathValue("project_key"))
		proj, ok := cache.Lookup(key)
		if !ok || !proj.Enabled {
			http.Error(w, "project not found or disabled", http.StatusForbidden)
			return
		}
		if origin := r.Header.Get("Origin"); origin != "" {
			if !proj.OriginAllowed(origin) {
				http.Error(w, "origin not allowed", http.StatusForbidden)
				return
			}
			w.Header().Set("Access-Control-Allow-Origin", origin)
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "public, max-age=300")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"enabled":        proj.Enabled,
			"sampleRate":     proj.SampleRate,
			"maskingMode":    proj.MaskingMode,
			"maskSelectors":  proj.MaskSelectors,
			"blockSelectors": proj.BlockSelectors,
			"phi":            proj.PHI,
			"requireConsent": proj.RequireConsent,
		})
	})

	ingestHandler := func(w http.ResponseWriter, r *http.Request) {
		handleIngest(w, r, cache, rdb, producer, spool, geo)
	}
	mux.HandleFunc("POST /v1/ingest", ingestHandler)
	mux.HandleFunc("POST /v1/beacon", ingestHandler)

	mux.HandleFunc("POST /v1/sdk-errors", func(w http.ResponseWriter, r *http.Request) {
		setCORS(w, r)
		body, err := io.ReadAll(io.LimitReader(r.Body, maxSDKErrorBytes+1))
		if err != nil || len(body) > maxSDKErrorBytes {
			http.Error(w, "payload too large", http.StatusRequestEntityTooLarge)
			return
		}
		var payload map[string]any
		if json.Unmarshal(body, &payload) == nil {
			clean := ScrubMeta(payload)
			log.Printf("sdk-error report: %v", clean)
		}
		w.WriteHeader(http.StatusNoContent)
	})

	mux.HandleFunc("OPTIONS /", func(w http.ResponseWriter, r *http.Request) {
		setCORS(w, r)
		w.WriteHeader(http.StatusNoContent)
	})

	srv := &http.Server{
		Addr:              cfg.CollectorAddr,
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
	}

	go func() {
		log.Printf("collector listening on %s", cfg.CollectorAddr)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("server failed: %v", err)
		}
	}()

	<-ctx.Done()
	log.Println("shutting down collector...")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = srv.Shutdown(shutdownCtx)
}

func handleIngest(
	w http.ResponseWriter,
	r *http.Request,
	cache *ProjectCache,
	rdb *redis.Client,
	producer *kgo.Client,
	spool *DiskSpool,
	geo *GeoResolver,
) {
	started := time.Now()

	// Step 1: Parse envelope headers (also accepts query params for sendBeacon)
	projectKey := headerOrQuery(r, "X-Replay-Project-Key", "project_key")
	sessionID := headerOrQuery(r, "X-Replay-Session-Id", "session_id")
	visitorID := headerOrQuery(r, "X-Replay-Visitor-Id", "visitor_id")
	sdkVersion := headerOrQuery(r, "X-Replay-Sdk-Version", "sdk_version")
	pageSeqStr := headerOrQuery(r, "X-Replay-Page-Seq", "page_seq")
	batchSeqStr := headerOrQuery(r, "X-Replay-Batch-Seq", "batch_seq")
	schemaStr := headerOrQuery(r, "X-Replay-Schema-Version", "schema_version")
	clientTSStr := headerOrQuery(r, "X-Replay-Client-Ts", "client_ts")
	rawPageURL := headerOrQuery(r, "X-Replay-Page-Url", "page_url")

	batchSeq, err := strconv.ParseUint(batchSeqStr, 10, 32)
	if projectKey == "" || sessionID == "" || err != nil || batchSeq == 0 {
		respondStatus(w, http.StatusBadRequest, "missing or invalid project_key, session_id, or batch_seq", started)
		return
	}

	// Step 2: In-memory project cache lookup (30s refresh + 60s negative cache, zero DB)
	proj, ok := cache.Lookup(projectKey)
	if !ok || !proj.Enabled {
		respondStatus(w, http.StatusForbidden, "project disabled or unknown", started)
		return
	}
	origin := r.Header.Get("Origin")
	if !proj.OriginAllowed(origin) {
		respondStatus(w, http.StatusForbidden, "origin not allowed", started)
		return
	}
	w.Header().Set("Access-Control-Allow-Origin", origin)

	// Step 3: Rate limit per project (Redis token bucket, default 2,000/s)
	allowed, retryAfter, rlErr := allowProject(r.Context(), rdb, proj.ID, rateLimitPerSec)
	if rlErr != nil {
		log.Printf("rate limiter error (fail-open): %v", rlErr)
	} else if !allowed {
		w.Header().Set("Retry-After", strconv.Itoa(retryAfter))
		respondStatus(w, http.StatusTooManyRequests, "rate limit exceeded", started)
		return
	}

	// Step 4: Validate size (max 1 MB compressed), schema version, timestamps
	rawBody, err := io.ReadAll(io.LimitReader(r.Body, maxBodyBytes+1))
	if err != nil {
		respondStatus(w, http.StatusBadRequest, "failed to read body", started)
		return
	}
	if len(rawBody) == 0 {
		respondStatus(w, http.StatusBadRequest, "empty body", started)
		return
	}
	if len(rawBody) > maxBodyBytes {
		respondStatus(w, http.StatusRequestEntityTooLarge, "body exceeds 1 MB limit", started)
		return
	}

	schemaVersion := uint32(1)
	if schemaStr != "" {
		v, err := strconv.ParseUint(schemaStr, 10, 32)
		if err != nil || v == 0 || v > maxSchemaVersion {
			respondStatus(w, http.StatusBadRequest, "unsupported schema_version", started)
			return
		}
		schemaVersion = uint32(v)
	}

	now := time.Now().UTC()
	clientTSMs := now.UnixMilli()
	if clientTSStr != "" {
		ts, ok := parseClientTS(clientTSStr)
		if !ok {
			respondStatus(w, http.StatusBadRequest, "invalid client_ts", started)
			return
		}
		if now.Sub(ts) > maxPastAge || ts.Sub(now) > maxFutureSkew {
			respondStatus(w, http.StatusBadRequest, "client_ts out of allowed window", started)
			return
		}
		clientTSMs = ts.UnixMilli()
	}

	var pageSeq uint32
	if pageSeqStr != "" {
		if v, err := strconv.ParseUint(pageSeqStr, 10, 32); err == nil {
			pageSeq = uint32(v)
		}
	}

	// Step 5: Enrich (server_ts, GeoIP country/region, parsed UA; IP is dropped immediately)
	enr := Enrich(r.UserAgent())
	enr.Country, enr.Region = geo.Lookup(r)

	// Step 6: Server-side PII scrub on URL and meta fields
	scrubbedURL := ""
	if rawPageURL != "" {
		scrubbedURL = ScrubURL(rawPageURL)
	}
	scrubbedMeta := parseAndScrubMeta(r.Header.Get("X-Replay-Meta"))

	encoding := "none"
	if strings.EqualFold(r.Header.Get("Content-Encoding"), "gzip") {
		encoding = "gzip"
	}

	// Step 7: Build protobuf envelope + still-compressed payload -> Kafka async produce
	// If Kafka is slow/down, fall back to bounded 20 GB local disk spool.
	env := &pb.RawBatchEnvelope{
		ProjectId:       proj.ID,
		ProjectKey:      projectKey,
		SessionId:       sessionID,
		VisitorId:       visitorID,
		PageSeq:         pageSeq,
		BatchSeq:        uint32(batchSeq),
		SchemaVersion:   schemaVersion,
		SdkVersion:      sdkVersion,
		ClientTsMs:      clientTSMs,
		ServerTsMs:      enr.ServerTS.UnixMilli(),
		Browser:         enr.Browser,
		Os:              enr.OS,
		DeviceType:      enr.DeviceType,
		Country:         enr.Country,
		Region:          enr.Region,
		PageUrl:         scrubbedURL,
		Meta:            scrubbedMeta,
		PayloadEncoding: encoding,
		Payload:         rawBody,
	}

	wire, err := proto.Marshal(env)
	if err != nil {
		respondStatus(w, http.StatusInternalServerError, "envelope encode failed", started)
		return
	}

	kafka.ProduceBytesAsync(producer, topicRaw, sessionID, wire, func(err error) {
		log.Printf("kafka produce failed, spooling batch: %v", err)
		if sErr := spool.Write(topicRaw, sessionID, wire); sErr != nil {
			log.Printf("disk spool write failed: %v", sErr)
		}
	})
	metrics.KafkaProduced.WithLabelValues(topicRaw).Inc()

	// Step 8: Return 204 No Content
	metrics.IngestRequests.WithLabelValues("204").Inc()
	metrics.IngestLatency.WithLabelValues("204").Observe(time.Since(started).Seconds())
	w.WriteHeader(http.StatusNoContent)
}

func headerOrQuery(r *http.Request, header, query string) string {
	if v := strings.TrimSpace(r.Header.Get(header)); v != "" {
		return v
	}
	return strings.TrimSpace(r.URL.Query().Get(query))
}

func parseClientTS(raw string) (time.Time, bool) {
	if ms, err := strconv.ParseInt(raw, 10, 64); err == nil {
		return time.UnixMilli(ms).UTC(), true
	}
	if t, err := time.Parse(time.RFC3339Nano, raw); err == nil {
		return t.UTC(), true
	}
	return time.Time{}, false
}

func parseAndScrubMeta(raw string) map[string]string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	var m map[string]any
	if json.Unmarshal([]byte(raw), &m) != nil {
		return nil
	}
	clean, ok := ScrubMeta(m).(map[string]any)
	if !ok {
		return nil
	}
	out := make(map[string]string, len(clean))
	for k, v := range clean {
		out[k] = fmt.Sprint(v)
	}
	return out
}

func respondStatus(w http.ResponseWriter, code int, msg string, started time.Time) {
	label := strconv.Itoa(code)
	metrics.IngestRequests.WithLabelValues(label).Inc()
	metrics.IngestLatency.WithLabelValues(label).Observe(time.Since(started).Seconds())
	http.Error(w, msg, code)
}

func setCORS(w http.ResponseWriter, r *http.Request) {
	if origin := r.Header.Get("Origin"); origin != "" {
		w.Header().Set("Access-Control-Allow-Origin", origin)
	}
	w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
	w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Content-Encoding, X-Replay-Project-Key, X-Replay-Session-Id, X-Replay-Visitor-Id, X-Replay-Page-Seq, X-Replay-Batch-Seq, X-Replay-Schema-Version, X-Replay-Sdk-Version, X-Replay-Client-Ts, X-Replay-Page-Url, X-Replay-Meta")
}