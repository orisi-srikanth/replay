package main

import (
	"context"
	"fmt"
	"math"
	"time"

	"github.com/redis/go-redis/v9"
)

var tokenBucketScript = redis.NewScript(`
local key      = KEYS[1]
local rate     = tonumber(ARGV[1])
local capacity = tonumber(ARGV[2])
local now_ms   = tonumber(ARGV[3])
local ttl_ms   = tonumber(ARGV[4])

local data   = redis.call("HMGET", key, "tokens", "ts")
local tokens = tonumber(data[1])
local ts     = tonumber(data[2])

if not tokens or not ts then
  tokens = capacity
  ts = now_ms
else
  local elapsed = math.max(0, now_ms - ts)
  local refill  = (elapsed / 1000.0) * rate
  tokens = math.min(capacity, tokens + refill)
  ts = now_ms
end

if tokens >= 1 then
  tokens = tokens - 1
  redis.call("HSET", key, "tokens", tokens, "ts", ts)
  redis.call("PEXPIRE", key, ttl_ms)
  return {1, 0}
end

local wait_ms = math.ceil(((1 - tokens) / rate) * 1000.0)
redis.call("HSET", key, "tokens", tokens, "ts", ts)
redis.call("PEXPIRE", key, ttl_ms)
return {0, wait_ms}
`)

func allowProject(ctx context.Context, rdb *redis.Client, projectID uint32, ratePerSec int) (bool, int, error) {
	if ratePerSec <= 0 {
		ratePerSec = 2000
	}
	key := fmt.Sprintf("rl:%d", projectID)
	nowMs := time.Now().UnixMilli()
	ttlMs := int64(5000)

	res, err := tokenBucketScript.Run(ctx, rdb, []string{key}, ratePerSec, ratePerSec, nowMs, ttlMs).Slice()
	if err != nil {
		return true, 0, err
	}

	allowed := res[0].(int64) == 1
	waitMs := res[1].(int64)
	retryAfterSec := 0
	if !allowed {
		retryAfterSec = int(math.Max(1, math.Ceil(float64(waitMs)/1000.0)))
	}
	return allowed, retryAfterSec, nil
}