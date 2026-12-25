package config

import (
	"log"
	"os"
	"strings"
)

type Config struct {
	CollectorAddr string
	PostgresURL   string
	RedisAddr     string
	RedisPassword string
	KafkaBrokers  []string
}

func Load() Config {
	return Config{
		CollectorAddr: getEnv("COLLECTOR_ADDR", ":8088"),
		PostgresURL:   mustEnv("POSTGRES_URL"),
		RedisAddr:     getEnv("REDIS_ADDR", "localhost:6379"),
		RedisPassword: mustEnv("REDIS_PASSWORD"),
		KafkaBrokers:  strings.Split(mustEnv("KAFKA_BROKERS"), ","),
	}
}

func getEnv(key, fallback string) string {
	if val := strings.TrimSpace(os.Getenv(key)); val != "" {
		return val
	}
	return fallback
}

func mustEnv(key string) string {
	val := strings.TrimSpace(os.Getenv(key))
	if val == "" {
		log.Fatalf("missing required environment variable: %s", key)
	}
	return val
}