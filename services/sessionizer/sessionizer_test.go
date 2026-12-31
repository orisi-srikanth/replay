package main

import (
	"testing"
	"time"
)

func TestComputeFrustration(t *testing.T) {
	// 2*3 + 3*1 + 1*2 + 2*1.5 + 1*1 = 6 + 3 + 2 + 3 + 1 = 15 over 3 active min => 5.0
	got := computeFrustration(2, 3, 1, 2, 1, 3*60*1000)
	if got != 5.0 {
		t.Fatalf("got %.2f, want 5.00", got)
	}
	// Minimum active minute floor = 1.0
	gotShort := computeFrustration(1, 0, 0, 0, 0, 10_000)
	if gotShort != 3.0 {
		t.Fatalf("got %.2f, want 3.00", gotShort)
	}
}

func TestIsDifferentUTCDay(t *testing.T) {
	before := time.Date(2026, 12, 29, 23, 59, 59, 0, time.UTC).UnixMilli()
	after := time.Date(2026, 12, 30, 0, 0, 1, 0, time.UTC).UnixMilli()
	same := time.Date(2026, 12, 29, 12, 0, 0, 0, time.UTC).UnixMilli()
	if !isDifferentUTCDay(before, after) {
		t.Fatalf("expected midnight rollover to return true")
	}
	if isDifferentUTCDay(before, same) {
		t.Fatalf("expected same UTC day to return false")
	}
}