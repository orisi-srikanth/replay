package main

import (
	"strings"
	"time"
)

type Enrichment struct {
	ServerTS   time.Time `json:"server_ts"`
	Browser    string    `json:"browser"`
	OS         string    `json:"os"`
	DeviceType string    `json:"device_type"`
	Country    string    `json:"country,omitempty"`
	Region     string    `json:"region,omitempty"`
}

func Enrich(userAgent string) Enrichment {
	browser, osName, device := parseUA(userAgent)
	return Enrichment{
		ServerTS:   time.Now().UTC(),
		Browser:    browser,
		OS:         osName,
		DeviceType: device,
	}
}

func parseUA(ua string) (browser, osName, device string) {
	low := strings.ToLower(ua)

	switch {
	case strings.Contains(low, "edg/"):
		browser = "Edge"
	case strings.Contains(low, "opr/") || strings.Contains(low, "opera"):
		browser = "Opera"
	case strings.Contains(low, "chrome/") || strings.Contains(low, "crios/"):
		browser = "Chrome"
	case strings.Contains(low, "firefox/") || strings.Contains(low, "fxios/"):
		browser = "Firefox"
	case strings.Contains(low, "safari/"):
		browser = "Safari"
	default:
		browser = "Unknown"
	}

	switch {
	case strings.Contains(low, "iphone") || strings.Contains(low, "ipad") || strings.Contains(low, "ipod"):
		osName = "iOS"
	case strings.Contains(low, "android"):
		osName = "Android"
	case strings.Contains(low, "windows"):
		osName = "Windows"
	case strings.Contains(low, "mac os x") || strings.Contains(low, "macintosh"):
		osName = "macOS"
	case strings.Contains(low, "linux"):
		osName = "Linux"
	default:
		osName = "Unknown"
	}

	switch {
	case strings.Contains(low, "ipad") || strings.Contains(low, "tablet"):
		device = "tablet"
	case strings.Contains(low, "mobile") || strings.Contains(low, "iphone") || strings.Contains(low, "ipod"):
		device = "mobile"
	default:
		device = "desktop"
	}

	return browser, osName, device
}