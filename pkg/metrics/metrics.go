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
	KafkaProduced = prometheus.NewCounterVec(
		prometheus.CounterOpts{
			Name: "replay_kafka_produced_total",
			Help: "Total messages produced to Kafka/Redpanda by topic.",
		},
		[]string{"topic"},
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
	prometheus.MustRegister(IngestRequests, KafkaProduced, ConsumerLagErrors)
}

func Handler() http.Handler {
	return promhttp.Handler()
}