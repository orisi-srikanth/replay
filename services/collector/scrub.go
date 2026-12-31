package main

import (
	"net/url"
	"regexp"
	"strings"
)

const redacted = "[REDACTED]"

var (
	emailRe = regexp.MustCompile(`(?i)[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}`)
	jwtRe   = regexp.MustCompile(`eyJ[A-Za-z0-9_\-]+\.eyJ[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+`)
	cardRe  = regexp.MustCompile(`\b(?:\d[ -]*?){13,19}\b`)
	ssnRe   = regexp.MustCompile(`\b\d{3}-\d{2}-\d{4}\b`)

	sensitiveKeys = map[string]bool{
		"password": true, "pass": true, "pwd": true,
		"token": true, "access_token": true, "refresh_token": true, "id_token": true,
		"auth": true, "authorization": true, "cookie": true,
		"api_key": true, "apikey": true, "key": true, "secret": true,
		"email": true, "mail": true, "phone": true, "mobile": true,
		"ssn": true, "otp": true, "code": true,
		"card": true, "credit_card": true, "cvv": true, "pan": true,
		"session": true, "sid": true, "sig": true, "signature": true,
		"ip": true, "ip_address": true,
	}
)

func ScrubURL(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return scrubString(raw)
	}
	u.User = nil
	u.Path = scrubString(u.Path)
	u.Fragment = scrubString(u.Fragment)
	if u.RawQuery != "" {
		q := u.Query()
		for k, vals := range q {
			if isSensitiveKey(k) {
				q.Set(k, redacted)
				continue
			}
			for i, v := range vals {
				vals[i] = scrubString(v)
			}
			q[k] = vals
		}
		u.RawQuery = q.Encode()
	}
	return u.String()
}

func ScrubMeta(v any) any {
	switch val := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(val))
		for k, item := range val {
			if isSensitiveKey(k) {
				out[k] = redacted
			} else {
				out[k] = ScrubMeta(item)
			}
		}
		return out
	case []any:
		out := make([]any, len(val))
		for i, item := range val {
			out[i] = ScrubMeta(item)
		}
		return out
	case string:
		return scrubString(val)
	default:
		return v
	}
}

func isSensitiveKey(k string) bool {
	return sensitiveKeys[strings.ToLower(strings.TrimSpace(k))]
}

func scrubString(s string) string {
	s = jwtRe.ReplaceAllString(s, redacted)
	s = emailRe.ReplaceAllString(s, redacted)
	s = ssnRe.ReplaceAllString(s, redacted)
	s = cardRe.ReplaceAllString(s, redacted)
	return s
}