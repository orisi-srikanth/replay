package main

import (
	"testing"
	"time"

	"replay/pkg/envelope"
)

func TestRageClickDetection(t *testing.T) {
	d := NewDetector()
	base := time.Date(2026, 12, 29, 10, 0, 0, 0, time.UTC)

	makeClick := func(ms int64, x, y int16) *ExtractedEvent {
		return &ExtractedEvent{
			SemanticEvent: envelope.SemanticEvent{
				ProjectID: 1, SessionID: "s1", EventType: "click",
				URLPath: "/buy", Selector: "#pay", X: x, Y: y,
				TS: base.Add(time.Duration(ms) * time.Millisecond),
			},
		}
	}

	if got := d.Process(makeClick(0, 100, 100)); len(got) != 0 {
		t.Fatalf("expected 0 insights after 1st click")
	}
	if got := d.Process(makeClick(300, 110, 105)); len(got) != 0 {
		t.Fatalf("expected 0 insights after 2nd click")
	}
	got := d.Process(makeClick(700, 108, 112))
	if len(got) != 1 || got[0].EventType != "rage_click" {
		t.Fatalf("expected rage_click on 3rd clustered click, got %+v", got)
	}
}

func TestErrorClickAndQuickBack(t *testing.T) {
	d := NewDetector()
	base := time.Date(2026, 12, 29, 10, 0, 0, 0, time.UTC)

	d.Process(&ExtractedEvent{SemanticEvent: envelope.SemanticEvent{
		ProjectID: 1, SessionID: "s2", EventType: "click",
		URLPath: "/checkout", Selector: "#submit", X: 50, Y: 60, TS: base,
	}})
	errIns := d.Process(&ExtractedEvent{SemanticEvent: envelope.SemanticEvent{
		ProjectID: 1, SessionID: "s2", EventType: "error",
		Props: map[string]string{"message": "TypeError"},
		TS:    base.Add(600 * time.Millisecond),
	}})
	if len(errIns) != 1 || errIns[0].EventType != "error_click" || errIns[0].Selector != "#submit" {
		t.Fatalf("expected error_click linked to #submit, got %+v", errIns)
	}

	d.Process(&ExtractedEvent{SemanticEvent: envelope.SemanticEvent{ProjectID: 1, SessionID: "s2", EventType: "page_view", URLPath: "/home", TS: base}})
	d.Process(&ExtractedEvent{SemanticEvent: envelope.SemanticEvent{ProjectID: 1, SessionID: "s2", EventType: "page_view", URLPath: "/product", TS: base.Add(2 * time.Second)}})
	qb := d.Process(&ExtractedEvent{SemanticEvent: envelope.SemanticEvent{ProjectID: 1, SessionID: "s2", EventType: "page_view", URLPath: "/home", TS: base.Add(6 * time.Second)}})
	if len(qb) != 1 || qb[0].EventType != "quick_back" || qb[0].Props["from_page"] != "/product" {
		t.Fatalf("expected quick_back, got %+v", qb)
	}

	// Anti-loop guard: derived events never re-emit
	if loop := d.Process(&qb[0]); len(loop) != 0 {
		t.Fatalf("anti-loop guard failed")
	}
}