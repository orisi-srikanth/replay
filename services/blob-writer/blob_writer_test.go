package main

import (
	"testing"
	"time"

	"replay/pkg/envelope/pb"
)

func TestBuildObjectKeyDeterministicAndGzip(t *testing.T) {
	ts := time.Date(2026, 12, 29, 10, 0, 0, 0, time.UTC).UnixMilli()
	env := &pb.RawBatchEnvelope{
		ProjectId:       42,
		SessionId:       "01a2a558-f400-715e-9f12-5fcaf7b21eaa",
		PageSeq:         3,
		BatchSeq:        17,
		ServerTsMs:      ts,
		PayloadEncoding: "gzip",
	}
	got := buildObjectKey(env)
	want := "raw/42/2026/12/29/01a2a558-f400-715e-9f12-5fcaf7b21eaa/p00003_b00000017.bin.gz"
	if got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
	// Idempotency check: same envelope always maps to identical key.
	if buildObjectKey(env) != want {
		t.Fatalf("object key is not deterministic")
	}

	env.PayloadEncoding = "none"
	wantRaw := "raw/42/2026/12/29/01a2a558-f400-715e-9f12-5fcaf7b21eaa/p00003_b00000017.bin"
	if buildObjectKey(env) != wantRaw {
		t.Fatalf("got %q, want %q", buildObjectKey(env), wantRaw)
	}
}