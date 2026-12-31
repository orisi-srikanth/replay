package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestScrubURLAndMeta(t *testing.T) {
	got := ScrubURL("https://user:pass@example.com/profile/alice@example.com?token=secret&keep=ok")
	if strings.Contains(got, "user:pass") || strings.Contains(got, "secret") || strings.Contains(got, "alice@example.com") {
		t.Fatalf("unexpected leaked PII in URL: %s", got)
	}
	if !strings.Contains(got, "keep=ok") {
		t.Fatalf("non-sensitive query param dropped: %s", got)
	}

	meta := ScrubMeta(map[string]any{
		"password": "hunter2",
		"nested":   map[string]any{"note": "contact bob@example.com"},
		"safe":     "checkout",
	}).(map[string]any)
	if meta["password"] != redacted {
		t.Fatalf("expected password redacted, got %v", meta["password"])
	}
	if strings.Contains(meta["nested"].(map[string]any)["note"].(string), "bob@example.com") {
		t.Fatalf("expected nested email redacted")
	}
	if meta["safe"] != "checkout" {
		t.Fatalf("safe field altered")
	}
}

func TestParseUA(t *testing.T) {
	b, osName, dev := parseUA("Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1")
	if b != "Safari" || osName != "iOS" || dev != "mobile" {
		t.Fatalf("unexpected iOS UA parse: %s %s %s", b, osName, dev)
	}
	b, osName, dev = parseUA("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0")
	if b != "Edge" || osName != "Windows" || dev != "desktop" {
		t.Fatalf("unexpected Edge UA parse: %s %s %s", b, osName, dev)
	}
}

func TestDiskSpoolCapAndReadyThreshold(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "spool")
	spool, err := NewDiskSpool(dir, 100)
	if err != nil {
		t.Fatalf("spool init failed: %v", err)
	}
	if spool.IsFull() {
		t.Fatalf("empty spool should not be full")
	}
	// Write 80 bytes including 4B header + topic "t" + key "k" => payload 74B
	if err := spool.Write("t", "k", make([]byte, 74)); err != nil {
		t.Fatalf("spool write failed: %v", err)
	}
	if !spool.IsFull() {
		t.Fatalf("expected spool IsFull at 80%% (%d / 100)", spool.UsedBytes())
	}
	if err := spool.Write("t", "k", make([]byte, 30)); err != ErrSpoolFull {
		t.Fatalf("expected ErrSpoolFull, got %v", err)
	}
	entries, _ := os.ReadDir(dir)
	if len(entries) != 1 {
		t.Fatalf("expected 1 spool file, got %d", len(entries))
	}
}

func TestProjectOriginAllowed(t *testing.T) {
	p := &ProjectConfig{AllowedOrigins: []string{"https://App.Example.com/"}}
	if !p.OriginAllowed("https://app.example.com") {
		t.Fatalf("expected normalized origin to match")
	}
	if p.OriginAllowed("https://evil.example.com") || p.OriginAllowed("") {
		t.Fatalf("expected unauthorized or empty origin rejected")
	}
}