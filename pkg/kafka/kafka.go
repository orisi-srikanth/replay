package kafka

import (
	"context"
	"encoding/json"

	"github.com/twmb/franz-go/pkg/kgo"
)

func NewProducer(brokers []string) (*kgo.Client, error) {
	return kgo.NewClient(
		kgo.SeedBrokers(brokers...),
		kgo.RequiredAcks(kgo.AllISRAcks()),
	)
}

func ProduceJSON(ctx context.Context, client *kgo.Client, topic, key string, payload any) error {
	bytes, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	record := &kgo.Record{
		Topic: topic,
		Key:   []byte(key), // keyed by session_id for ordering!
		Value: bytes,
	}
	return client.ProduceSync(ctx, record).FirstErr()
}

func NewConsumer(brokers []string, group, topic string) (*kgo.Client, error) {
	return kgo.NewClient(
		kgo.SeedBrokers(brokers...),
		kgo.ConsumerGroup(group),
		kgo.ConsumeTopics(topic),
		kgo.DisableAutoCommit(), // commit only after DB/S3 write succeeds!
	)
}