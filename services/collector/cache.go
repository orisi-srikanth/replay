package main

import (
	"context"
	"log"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	projectRefreshInterval = 30 * time.Second
	negativeCacheTTL       = 60 * time.Second
	maxNegativeEntries     = 50000
)

type ProjectConfig struct {
	ID             uint32   `json:"id"`
	ProjectKey     string   `json:"project_key"`
	AllowedOrigins []string `json:"allowed_origins"`
	SampleRate     int16    `json:"sample_rate"`
	MaskingMode    string   `json:"masking_mode"`
	MaskSelectors  []string `json:"mask_selectors"`
	BlockSelectors []string `json:"block_selectors"`
	PHI            bool     `json:"phi"`
	RequireConsent bool     `json:"require_consent"`
	Enabled        bool     `json:"enabled"`
}

func (p *ProjectConfig) OriginAllowed(origin string) bool {
	if origin == "" {
		return false
	}
	norm := normalizeOrigin(origin)
	if norm == "" {
		return false
	}
	for _, allowed := range p.AllowedOrigins {
		if normalizeOrigin(allowed) == norm {
			return true
		}
	}
	return false
}

func normalizeOrigin(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Scheme == "" || u.Host == "" {
		return ""
	}
	return strings.ToLower(u.Scheme + "://" + u.Host)
}

type ProjectCache struct {
	pg       *pgxpool.Pool
	mu       sync.RWMutex
	projects map[string]*ProjectConfig
	missing  map[string]time.Time
	ready    bool
}

func NewProjectCache(pg *pgxpool.Pool) *ProjectCache {
	return &ProjectCache{
		pg:       pg,
		projects: make(map[string]*ProjectConfig),
		missing:  make(map[string]time.Time),
	}
}

func (c *ProjectCache) Start(ctx context.Context) {
	if err := c.Refresh(ctx); err != nil {
		log.Printf("initial project cache refresh failed: %v", err)
	}
	go func() {
		ticker := time.NewTicker(projectRefreshInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if err := c.Refresh(ctx); err != nil {
					log.Printf("project cache refresh failed: %v", err)
				}
			}
		}
	}()
}

func (c *ProjectCache) Refresh(ctx context.Context) error {
	rows, err := c.pg.Query(ctx, `
		SELECT
			id,
			project_key,
			COALESCE(allowed_origins, '{}'),
			COALESCE(sample_rate, 100),
			COALESCE(masking_mode, 'strict'),
			COALESCE(mask_selectors, '{}'),
			COALESCE(block_selectors, '{}'),
			COALESCE(phi, true),
			COALESCE(require_consent, false),
			COALESCE(enabled, true)
		FROM projects
		WHERE project_key IS NOT NULL
	`)
	if err != nil {
		return err
	}
	defer rows.Close()

	next := make(map[string]*ProjectConfig)
	for rows.Next() {
		var p ProjectConfig
		if err := rows.Scan(
			&p.ID,
			&p.ProjectKey,
			&p.AllowedOrigins,
			&p.SampleRate,
			&p.MaskingMode,
			&p.MaskSelectors,
			&p.BlockSelectors,
			&p.PHI,
			&p.RequireConsent,
			&p.Enabled,
		); err != nil {
			return err
		}
		pc := p
		next[p.ProjectKey] = &pc
	}
	if err := rows.Err(); err != nil {
		return err
	}

	now := time.Now()
	c.mu.Lock()
	c.projects = next
	c.ready = true
	for k, exp := range c.missing {
		if now.After(exp) {
			delete(c.missing, k)
			continue
		}
		if _, exists := next[k]; exists {
			delete(c.missing, k)
		}
	}
	c.mu.Unlock()
	return nil
}

func (c *ProjectCache) Lookup(key string) (*ProjectConfig, bool) {
	now := time.Now()

	c.mu.RLock()
	if p, ok := c.projects[key]; ok {
		c.mu.RUnlock()
		return p, true
	}
	if exp, neg := c.missing[key]; neg && now.Before(exp) {
		c.mu.RUnlock()
		return nil, false
	}
	c.mu.RUnlock()

	c.mu.Lock()
	if len(c.missing) < maxNegativeEntries {
		c.missing[key] = now.Add(negativeCacheTTL)
	}
	c.mu.Unlock()
	return nil, false
}

func (c *ProjectCache) Ready() bool {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.ready
}