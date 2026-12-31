package main

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/twmb/franz-go/pkg/kgo"

	"replay/pkg/kafka"
	"replay/pkg/metrics"
)

const (
	defaultSpoolMaxBytes int64 = 20 << 30 // 20 GB cap
	spoolReadyThreshold        = 0.80     // /readyz fails at 80% full
	spoolReplayInterval        = 2 * time.Second
)

var ErrSpoolFull = errors.New("disk spool is full")

type DiskSpool struct {
	dir      string
	maxBytes int64
	mu       sync.Mutex
	used     int64
	seq      atomic.Uint64
}

func NewDiskSpool(dir string, maxBytes int64) (*DiskSpool, error) {
	if maxBytes <= 0 {
		maxBytes = defaultSpoolMaxBytes
	}
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return nil, err
	}
	s := &DiskSpool{dir: dir, maxBytes: maxBytes}
	if err := s.recalculateUsage(); err != nil {
		return nil, err
	}
	return s, nil
}

func (s *DiskSpool) recalculateUsage() error {
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		return err
	}
	var total int64
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		if strings.HasSuffix(entry.Name(), ".tmp") {
			_ = os.Remove(filepath.Join(s.dir, entry.Name()))
			continue
		}
		if info, err := entry.Info(); err == nil {
			total += info.Size()
		}
	}
	s.mu.Lock()
	s.used = total
	s.mu.Unlock()
	metrics.SpoolBytes.Set(float64(total))
	return nil
}

// Write stores [topicLen(2)][keyLen(2)][topic][key][value] atomically on disk.
func (s *DiskSpool) Write(topic, key string, value []byte) error {
	recLen := 4 + len(topic) + len(key) + len(value)
	s.mu.Lock()
	if s.used+int64(recLen) > s.maxBytes {
		s.mu.Unlock()
		metrics.SpoolWrites.WithLabelValues("dropped").Inc()
		return ErrSpoolFull
	}
	s.mu.Unlock()

	buf := make([]byte, recLen)
	binary.BigEndian.PutUint16(buf[0:2], uint16(len(topic)))
	binary.BigEndian.PutUint16(buf[2:4], uint16(len(key)))
	off := 4
	off += copy(buf[off:], topic)
	off += copy(buf[off:], key)
	copy(buf[off:], value)

	name := fmt.Sprintf("%020d_%010d.spool", time.Now().UnixNano(), s.seq.Add(1))
	finalPath := filepath.Join(s.dir, name)
	tmpPath := finalPath + ".tmp"

	if err := os.WriteFile(tmpPath, buf, 0o600); err != nil {
		metrics.SpoolWrites.WithLabelValues("dropped").Inc()
		return err
	}
	if err := os.Rename(tmpPath, finalPath); err != nil {
		_ = os.Remove(tmpPath)
		metrics.SpoolWrites.WithLabelValues("dropped").Inc()
		return err
	}

	s.mu.Lock()
	s.used += int64(len(buf))
	usedNow := s.used
	s.mu.Unlock()
	metrics.SpoolBytes.Set(float64(usedNow))
	metrics.SpoolWrites.WithLabelValues("ok").Inc()
	return nil
}

func (s *DiskSpool) UsedBytes() int64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.used
}

func (s *DiskSpool) IsFull() bool {
	return float64(s.UsedBytes()) >= float64(s.maxBytes)*spoolReadyThreshold
}

func (s *DiskSpool) StartReplay(ctx context.Context, producer *kgo.Client) {
	go func() {
		ticker := time.NewTicker(spoolReplayInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				s.replayOnce(ctx, producer)
			}
		}
	}()
}

func (s *DiskSpool) replayOnce(ctx context.Context, producer *kgo.Client) {
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		log.Printf("spool read dir failed: %v", err)
		return
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		if !e.IsDir() && strings.HasSuffix(e.Name(), ".spool") {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names) // FIFO replay

	for _, name := range names {
		if ctx.Err() != nil {
			return
		}
		path := filepath.Join(s.dir, name)
		raw, err := os.ReadFile(path)
		if err != nil || len(raw) < 4 {
			log.Printf("spool skipping unreadable file %s", name)
			continue
		}
		topicLen := int(binary.BigEndian.Uint16(raw[0:2]))
		keyLen := int(binary.BigEndian.Uint16(raw[2:4]))
		headerEnd := 4 + topicLen + keyLen
		if headerEnd > len(raw) {
			log.Printf("spool corrupt header in %s", name)
			continue
		}
		topic := string(raw[4 : 4+topicLen])
		key := string(raw[4+topicLen : headerEnd])
		payload := raw[headerEnd:]

		sendCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		err = kafka.ProduceBytesSync(sendCtx, producer, topic, key, payload)
		cancel()
		if err != nil {
			// Stop this pass; retry next tick once Kafka recovers.
			return
		}
		if err := os.Remove(path); err == nil {
			s.mu.Lock()
			s.used -= int64(len(raw))
			if s.used < 0 {
				s.used = 0
			}
			usedNow := s.used
			s.mu.Unlock()
			metrics.SpoolBytes.Set(float64(usedNow))
		}
	}
}