package config

import (
	"bufio"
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

// LoadDotEnv populates unset environment variables from deploy/.env for local development.
// Existing environment variables (Docker, Kubernetes, CI, shell overrides) are never overwritten.
func LoadDotEnv() {
	candidates := []string{"deploy/.env", "../deploy/.env", "../../deploy/.env"}
	for _, path := range candidates {
		f, err := os.Open(path)
		if err != nil {
			continue
		}
		scanner := bufio.NewScanner(f)
		for scanner.Scan() {
			line := strings.TrimSpace(scanner.Text())
			if line == "" || strings.HasPrefix(line, "#") {
				continue
			}
			key, val, ok := strings.Cut(line, "=")
			if !ok {
				continue
			}
			key = strings.TrimSpace(key)
			if key == "" {
				continue
			}
			if _, exists := os.LookupEnv(key); exists {
				continue
			}
			val = strings.TrimSpace(val)
			if len(val) >= 2 && ((val[0] == '"' && val[len(val)-1] == '"') || (val[0] == '\'' && val[len(val)-1] == '\'')) {
				val = val[1 : len(val)-1]
			}
			_ = os.Setenv(key, val)
		}
		_ = f.Close()
		return
	}
}

func Load() Config {
	LoadDotEnv()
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