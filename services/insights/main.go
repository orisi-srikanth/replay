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
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/google/uuid"
	"github.com/twmb/franz-go/pkg/kgo"

	"replay/pkg/envelope"
	"replay/pkg/config"
	"replay/pkg/kafka"
	"replay/pkg/metrics"
)

const (
	serviceName   = "insights"
	consumerGroup = "insights-v1"
	topicEvents   = "replay.events.v1"

	rageClickCount  = 3
	rageWindowMs    = int64(1000)
	rageRadiusPx    = 30.0
	rageCooldownMs  = int64(1500)
	errorWindowMs   = int64(1000)
	quickBackMs     = int64(7000)
	sessionIdleEvict = 35 * time.Minute
	evictInterval   = 2 * time.Minute
)

var insightNamespace = uuid.MustParse("6ba7b810-9dad-11d1-80b4-00c04fd430c8")

type ExtractedEvent struct {
	envelope.SemanticEvent
	EventID string `json:"event_id,omitempty"`
}

type clickPoint struct {
	tsMs     int64
	x        int16
	y        int16
	urlPath  string
	selector string
	pageSeq  uint16
	batchSeq uint32
}

type pageVisit struct {
	path string
	tsMs int64
}

type sessionWindow struct {
	lastSeen   time.Time
	clicks     []clickPoint
	lastClick  *clickPoint
	lastRageMs int64
	pages      []pageVisit
}

type Detector struct {
	mu       sync.Mutex
	sessions map[string]*sessionWindow
}

func NewDetector() *Detector {
	return &Detector{sessions: make(map[string]*sessionWindow)}
}

func (d *Detector) Process(ev *ExtractedEvent) []ExtractedEvent {
	// Anti-loop guard: never re-process derived insight events
	switch ev.EventType {
	case "click", "error", "page_view":
	default:
		return nil
	}

	evTS := ev.TS.UTC()
	if evTS.IsZero() {
		evTS = time.Now().UTC()
	}
	nowMs := evTS.UnixMilli()

	d.mu.Lock()
	defer d.mu.Unlock()

	sw, ok := d.sessions[ev.SessionID]
	if !ok {
		sw = &sessionWindow{}
		d.sessions[ev.SessionID] = sw
	}
	sw.lastSeen = time.Now()

	derived := make([]ExtractedEvent, 0, 1)

	switch ev.EventType {
	case "click":
		cp := clickPoint{
			tsMs:     nowMs,
			x:        ev.X,
			y:        ev.Y,
			urlPath:  ev.URLPath,
			selector: ev.Selector,
			pageSeq:  ev.PageSeq,
			batchSeq: ev.BatchSeq,
		}
		sw.lastClick = &cp

		// Keep only clicks inside rageWindowMs
		cutoff := nowMs - rageWindowMs
		kept := sw.clicks[:0]
		for _, c := range sw.clicks {
			if c.tsMs >= cutoff {
				kept = append(kept, c)
			}
		}
		sw.clicks = append(kept, cp)

		if len(sw.clicks) >= rageClickCount && (sw.lastRageMs == 0 || nowMs-sw.lastRageMs >= rageCooldownMs) {
			if hasCluster(sw.clicks, rageClickCount, rageRadiusPx) {
				sw.lastRageMs = nowMs
				derived = append(derived, buildInsight(ev, "rage_click", evTS, ev.Selector, ev.URLPath, ev.X, ev.Y, map[string]string{
					"source":      "server_insights",
					"click_count": fmt.Sprintf("%d", len(sw.clicks)),
				}))
			}
		}

	case "error":
		if sw.lastClick != nil && nowMs >= sw.lastClick.tsMs && nowMs-sw.lastClick.tsMs <= errorWindowMs {
			lc := sw.lastClick
			props := map[string]string{
				"source":        "server_insights",
				"click_to_err":  fmt.Sprintf("%dms", nowMs-lc.tsMs),
				"clicked_page":  lc.urlPath,
			}
			if msg := ev.Props["message"]; msg != "" {
				props["message"] = msg
			}
			derived = append(derived, buildInsight(ev, "error_click", evTS, lc.selector, lc.urlPath, lc.x, lc.y, props))
			sw.lastClick = nil // one error_click per click
		}

	case "page_view":
		if ev.URLPath == "" {
			return nil
		}
		sw.pages = append(sw.pages, pageVisit{path: ev.URLPath, tsMs: nowMs})
		if len(sw.pages) > 6 {
			sw.pages = sw.pages[len(sw.pages)-6:]
		}
		// Check A -> B -> A within quickBackMs (7s)
		if n := len(sw.pages); n >= 3 {
			prev2 := sw.pages[n-3]
			prev1 := sw.pages[n-2]
			curr := sw.pages[n-1]
			if prev2.path == curr.path && prev1.path != curr.path && curr.tsMs-prev1.tsMs <= quickBackMs && curr.tsMs >= prev1.tsMs {
				derived = append(derived, buildInsight(ev, "quick_back", evTS, "", curr.path, 0, 0, map[string]string{
					"source":    "server_insights",
					"from_page": prev1.path,
					"dwell_ms":  fmt.Sprintf("%d", curr.tsMs-prev1.tsMs),
				}))
			}
		}
	}

	return derived
}

func (d *Detector) EvictIdle(maxAge time.Duration) int {
	cutoff := time.Now().Add(-maxAge)
	removed := 0
	d.mu.Lock()
	for sid, sw := range d.sessions {
		if sw.lastSeen.Before(cutoff) {
			delete(d.sessions, sid)
			removed++
		}
	}
	d.mu.Unlock()
	return removed
}

func hasCluster(clicks []clickPoint, minCount int, radius float64) bool {
	for i := range clicks {
		count := 0
		for j := range clicks {
			dx := float64(clicks[i].x - clicks[j].x)
			dy := float64(clicks[i].y - clicks[j].y)
			if math.Hypot(dx, dy) <= radius {
				count++
			}
		}
		if count >= minCount {
			return true
		}
	}
	return false
}

func buildInsight(
	src *ExtractedEvent,
	eventType string,
	ts time.Time,
	selector, urlPath string,
	x, y int16,
	props map[string]string,
) ExtractedEvent {
	// Deterministic UUIDv5 makes retries idempotent downstream
	seed := fmt.Sprintf("%s:%d:%d:%s:%d:%s", src.SessionID, src.PageSeq, src.BatchSeq, eventType, ts.UnixMilli(), selector)
	eid := uuid.NewSHA1(insightNamespace, []byte(seed)).String()
	return ExtractedEvent{
		SemanticEvent: envelope.SemanticEvent{
			ProjectID:  src.ProjectID,
			Date:       ts.Format("2006-01-02"),
			TS:         ts,
			SessionID:  src.SessionID,
			PageSeq:    src.PageSeq,
			EventType:  eventType,
			URLPath:    urlPath,
			URLHost:    src.URLHost,
			DeviceType: src.DeviceType,
			Selector:   selector,
			X:          x,
			Y:          y,
			Props:      props,
			BatchSeq:   src.BatchSeq,
		},
		EventID: eid,
	}
}

func main() {
	config.LoadDotEnv()
	addr := getEnv("INSIGHTS_ADDR", ":8097")
	brokers := strings.Split(mustEnv("KAFKA_BROKERS"), ",")

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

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

	detector := NewDetector()
	go func() {
		ticker := time.NewTicker(evictInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if n := detector.EvictIdle(sessionIdleEvict); n > 0 {
					log.Printf("evicted %d idle insight windows", n)
				}
			}
		}
	}()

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
			var ev ExtractedEvent
			if err := json.Unmarshal(rec.Value, &ev); err != nil || ev.ProjectID == 0 || ev.SessionID == "" {
				_ = consumer.CommitRecords(ctx, rec)
				continue
			}
			derived := detector.Process(&ev)
			failed := false
			for _, ins := range derived {
				if err := publishInsight(ctx, producer, &ins); err != nil {
					log.Printf("publish insight failed (%s): %v", ins.EventType, err)
					metrics.ConsumerLagErrors.WithLabelValues(serviceName).Inc()
					failed = true
					break
				}
			}
			if !failed {
				_ = consumer.CommitRecords(ctx, rec)
			}
		}
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = srv.Shutdown(shutdownCtx)
}

func publishInsight(ctx context.Context, producer *kgo.Client, ins *ExtractedEvent) error {
	pubCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if err := kafka.ProduceJSON(pubCtx, producer, topicEvents, ins.SessionID, ins); err != nil {
		return err
	}
	metrics.KafkaProduced.WithLabelValues(topicEvents).Inc()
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