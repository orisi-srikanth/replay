package main

import (
	"log"
	"net"
	"net/http"
	"strings"

	"github.com/oschwald/maxminddb-golang"
)

type GeoResolver struct {
	reader *maxminddb.Reader
}

type geoRecord struct {
	Country struct {
		ISOCode string `maxminddb:"iso_code"`
	} `maxminddb:"country"`
	Subdivisions []struct {
		ISOCode string `maxminddb:"iso_code"`
	} `maxminddb:"subdivisions"`
}

func NewGeoResolver(mmdbPath string) *GeoResolver {
	mmdbPath = strings.TrimSpace(mmdbPath)
	if mmdbPath == "" {
		log.Println("GEOIP_DB_PATH not set; country/region enrichment disabled")
		return &GeoResolver{}
	}
	reader, err := maxminddb.Open(mmdbPath)
	if err != nil {
		log.Printf("geoip open failed (%s): %v; continuing without geo lookup", mmdbPath, err)
		return &GeoResolver{}
	}
	return &GeoResolver{reader: reader}
}

// Lookup resolves (country, region) and never stores or returns the raw IP.
func (g *GeoResolver) Lookup(r *http.Request) (country, region string) {
	if g == nil || g.reader == nil {
		return "", ""
	}
	ipStr := extractClientIP(r)
	ip := net.ParseIP(ipStr)
	if ip == nil {
		return "", ""
	}
	var rec geoRecord
	if err := g.reader.Lookup(ip, &rec); err != nil {
		return "", ""
	}
	country = rec.Country.ISOCode
	if len(rec.Subdivisions) > 0 {
		region = rec.Subdivisions[0].ISOCode
	}
	return country, region
}

func (g *GeoResolver) Close() {
	if g != nil && g.reader != nil {
		_ = g.reader.Close()
	}
}

func extractClientIP(r *http.Request) string {
	if cf := strings.TrimSpace(r.Header.Get("CF-Connecting-IP")); cf != "" {
		return cf
	}
	if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
		first := strings.TrimSpace(strings.Split(xff, ",")[0])
		if first != "" {
			return first
		}
	}
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err == nil {
		return host
	}
	return strings.TrimSpace(r.RemoteAddr)
} 