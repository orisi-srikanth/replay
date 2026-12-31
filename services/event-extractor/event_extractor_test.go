package main

import (
	"bytes"
	"compress/gzip"
	"testing"
	"time"

	"replay/pkg/envelope/pb"
)

func TestExtractSemanticEventsSkipsDOMSnapshots(t *testing.T) {
	ts := time.Date(2026, 12, 29, 10, 0, 0, 0, time.UTC).UnixMilli()
	env := &pb.RawBatchEnvelope{
		ProjectId:  7,
		SessionId:  "01a2a558-f400-715e-9f12-5fcaf7b21eaa",
		PageSeq:    2,
		BatchSeq:   5,
		DeviceType: "mobile",
		PageUrl:    "https://Shop.Example.com/checkout",
		ClientTsMs: ts,
	}
	payload := []byte(`{"events":[
		{"event_id":"e1","event_type":"rrweb:2","data":{"node":{}}},
		{"event_id":"e2","event_type":"click","timestamp":"2026-12-29T10:00:01Z","data":{"selector":"#buy","x":42,"y":99}},
		{"event_id":"e3","event_type":"javascript_error","data":{"message":"boom"}}
	]}`)

	got, err := extractSemanticEvents(env, payload)
	if err != nil {
		t.Fatalf("extract failed: %v", err)
	}
	if len(got) != 2 {
		t.Fatalf("expected 2 semantic events, got %d", len(got))
	}
	if got[0].EventType != "click" || got[0].Selector != "#buy" || got[0].URLHost != "shop.example.com" || got[0].URLPath != "/checkout" {
		t.Fatalf("unexpected first event: %+v", got[0])
	}
	if got[1].EventType != "error" || got[1].Props["message"] != "boom" {
		t.Fatalf("unexpected second event: %+v", got[1])
	}
}

func TestDecodePayloadRejectsGzipBomb(t *testing.T) {
	var buf bytes.Buffer
	gw := gzip.NewWriter(&buf)
	big := bytes.Repeat([]byte("A"), maxDecompressedSize+1024)
	if _, err := gw.Write(big); err != nil {
		t.Fatalf("gzip write failed: %v", err)
	}
	_ = gw.Close()

	if _, err := decodePayload(buf.Bytes(), "gzip"); err == nil {
		t.Fatalf("expected gzip bomb error, got nil")
	}
}