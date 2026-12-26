package envelope

import "time"

const (
	TopicRaw           = "replay.raw.v1"
	TopicEvents        = "replay.events.v1"
	TopicSessionClosed = "replay.session-closed.v1"
)

type RawBatch struct {
	ProjectID  uint32          `json:"project_id"`
	ProjectKey string          `json:"project_key"`
	SessionID  string          `json:"session_id"`
	VisitorID  string          `json:"visitor_id"`
	PageSeq    uint16          `json:"page_seq"`
	BatchSeq   uint32          `json:"batch_seq"`
	SDKVersion string          `json:"sdk_version"`
	ClientTS   time.Time       `json:"client_ts"`
	ReceivedAt time.Time       `json:"received_at"`
	UserIDHash string          `json:"user_id_hash,omitempty"`
	Events     []IncomingEvent `json:"events"`
}

type IncomingEvent struct {
	EventID   string         `json:"event_id"`
	Timestamp time.Time      `json:"timestamp"`
	EventType string         `json:"event_type"`
	Data      map[string]any `json:"data"`
}

type SemanticEvent struct {
	ProjectID   uint32            `json:"project_id"`
	Date        string            `json:"date"`
	TS          time.Time         `json:"ts"`
	SessionID   string            `json:"session_id"`
	PageSeq     uint16            `json:"page_seq"`
	EventType   string            `json:"event_type"`
	URLPath     string            `json:"url_path"`
	URLHost     string            `json:"url_host"`
	DeviceType  string            `json:"device_type"`
	Selector    string            `json:"selector"`
	ElementText string            `json:"element_text"`
	X           int16             `json:"x"`
	Y           int16             `json:"y"`
	Value       float64           `json:"value"`
	Props       map[string]string `json:"props"`
	BatchSeq    uint32            `json:"batch_seq"`
}

type SessionClosed struct {
	ProjectID uint32    `json:"project_id"`
	SessionID string    `json:"session_id"`
	ClosedAt  time.Time `json:"closed_at"`
	Reason    string    `json:"reason"`
}