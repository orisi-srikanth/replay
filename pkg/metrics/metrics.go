package metrics

import (
	"net/http"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

var (
	IngestRequests = prometheus.NewCounterVec(
		prometheus.CounterOpts{
			Name: "replay_ingest_requests_total",
			Help: "Total ingest HTTP requests by status code.",
		},
		[]string{"status"},
	)
	IngestLatency = prometheus.NewHistogramVec(
		prometheus.HistogramOpts{
			Name:    "replay_ingest_latency_seconds",
			Help:    "Ingest request latency distribution.",
			Buckets: []float64{0.002, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0},
		},
		[]string{"status"},
	)
	KafkaProduced = prometheus.NewCounterVec(
		prometheus.CounterOpts{
			Name: "replay_kafka_produced_total",
			Help: "Total messages produced to Kafka/Redpanda by topic.",
		},
		[]string{"topic"},
	)
	SpoolBytes = prometheus.NewGauge(
		prometheus.GaugeOpts{
			Name: "replay_collector_spool_bytes",
			Help: "Current disk spool usage in bytes.",
		},
	)
	SpoolWrites = prometheus.NewCounterVec(
		prometheus.CounterOpts{
			Name: "replay_collector_spool_writes_total",
			Help: "Total records written to or dropped from the disk spool.",
		},
		[]string{"result"},
	)
	ConsumerLagErrors = prometheus.NewCounterVec(
		prometheus.CounterOpts{
			Name: "replay_consumer_errors_total",
			Help: "Total stream consumer processing errors by service.",
		},
		[]string{"service"},
	)
)

func init() {
	prometheus.MustRegister(
		IngestRequests,
		IngestLatency,
		KafkaProduced,
		SpoolBytes,
		SpoolWrites,
		ConsumerLagErrors,
	)
}

func Handler() http.Handler {
	return promhttp.Handler()
}