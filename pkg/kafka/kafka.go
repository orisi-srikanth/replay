package kafka

import (
	"context"
	"encoding/json"
	"log"
	"time"

	"github.com/twmb/franz-go/pkg/kgo"
)

func NewProducer(brokers []string) (*kgo.Client, error) {
	return kgo.NewClient(
		kgo.SeedBrokers(brokers...),
		kgo.RequiredAcks(kgo.AllISRAcks()),                 // acks=all (idempotent ON by default in franz-go)
		kgo.ProducerLinger(5*time.Millisecond),             // linger.ms=5
		kgo.ProducerBatchCompression(kgo.ZstdCompression()), // compression=zstd
		kgo.RecordDeliveryTimeout(30*time.Second),
	)
}

func ProduceBytesAsync(client *kgo.Client, topic, key string, value []byte, onErr func(error)) {
	rec := &kgo.Record{
		Topic: topic,
		Key:   []byte(key),
		Value: value,
	}
	client.Produce(context.Background(), rec, func(_ *kgo.Record, err error) {
		if err != nil {
			if onErr != nil {
				onErr(err)
			} else {
				log.Printf("kafka async produce failed (topic=%s): %v", topic, err)
			}
		}
	})
}

func ProduceBytesSync(ctx context.Context, client *kgo.Client, topic, key string, value []byte) error {
	rec := &kgo.Record{
		Topic: topic,
		Key:   []byte(key),
		Value: value,
	}
	return client.ProduceSync(ctx, rec).FirstErr()
}

func ProduceJSON(ctx context.Context, client *kgo.Client, topic, key string, payload any) error {
	bytes, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	return ProduceBytesSync(ctx, client, topic, key, bytes)
}

func NewConsumer(brokers []string, group, topic string) (*kgo.Client, error) {
	return kgo.NewClient(
		kgo.SeedBrokers(brokers...),
		kgo.ConsumerGroup(group),
		kgo.ConsumeTopics(topic),
		kgo.DisableAutoCommit(), // commit only after DB/S3 write succeeds!
	)
}