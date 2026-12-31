package main

import (
	"testing"
	"time"

	"replay/pkg/envelope"
)

func TestDedupeKeyDistinguishesEventsAtSameMillisecond(t *testing.T) {
	ts := time.Date(2026, 12, 29, 10, 0, 0, 123000000, time.UTC)
	a := &ExtractedEvent{
		SemanticEvent: envelope.SemanticEvent{SessionID: "s1", PageSeq: 1, BatchSeq: 2, EventType: "click", TS: ts},
		EventID:       "e1",
	}
	b := &ExtractedEvent{
		SemanticEvent: envelope.SemanticEvent{SessionID: "s1", PageSeq: 1, BatchSeq: 2, EventType: "click", TS: ts},
		EventID:       "e2",
	}
	if dedupeKey(a) == dedupeKey(b) {
		t.Fatalf("distinct events produced identical dedupe keys")
	}
	if dedupeKey(a) != dedupeKey(a) {
		t.Fatalf("dedupe key is not deterministic")
	}
}

func TestIsHeatmapEvent(t *testing.T) {
	for _, yes := range []string{"click", "rage_click", "dead_click", "error_click"} {
		if !isHeatmapEvent(yes) {
			t.Fatalf("expected %s to be a heatmap event", yes)
		}
	}
	for _, no := range []string{"page_view", "error", "scroll_depth", "vital"} {
		if isHeatmapEvent(no) {
			t.Fatalf("expected %s NOT to be a heatmap event", no)
		}
	}
}