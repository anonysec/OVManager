// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

package auth

import (
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
)

// TrustedProxies is an opt-in comma-separated list of CDN/reverse-proxy
// addresses or CIDRs. When empty, forwarded headers are ignored and the
// direct peer is the client, as before.
const TrustedProxiesEnv = "TrustedProxies"

var proxyCache struct {
	once sync.Once
	nets []*net.IPNet
}

func trustedProxies() []*net.IPNet {
	proxyCache.once.Do(func() {
		for _, raw := range strings.Split(os.Getenv(TrustedProxiesEnv), ",") {
			raw = strings.TrimSpace(raw)
			if raw == "" {
				continue
			}
			if !strings.Contains(raw, "/") {
				if ip := net.ParseIP(raw); ip != nil {
					bits := 32
					if ip.To4() == nil {
						bits = 128
					}
					raw += "/" + strconv.Itoa(bits)
				}
			}
			if _, network, err := net.ParseCIDR(raw); err == nil {
				proxyCache.nets = append(proxyCache.nets, network)
			}
		}
	})
	return proxyCache.nets
}

func isTrustedProxy(ip string) bool {
	parsed := net.ParseIP(strings.Trim(ip, "[]"))
	if parsed == nil {
		return false
	}
	for _, network := range trustedProxies() {
		if network.Contains(parsed) {
			return true
		}
	}
	return false
}

func peerIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// ClientIP returns the real client when the direct peer is a configured CDN
// or reverse proxy. Forwarded values are ignored for every other peer, so a
// direct client cannot choose its own rate-limit bucket.
func ClientIP(r *http.Request) string {
	peer := peerIP(r)
	if !isTrustedProxy(peer) {
		return peer
	}
	for _, header := range []string{"X-Forwarded-For", "X-Real-IP"} {
		values := r.Header.Values(header)
		if len(values) == 0 {
			continue
		}
		parts := strings.Split(strings.Join(values, ","), ",")
		for i := len(parts) - 1; i >= 0; i-- {
			candidate := strings.TrimSpace(parts[i])
			if net.ParseIP(strings.Trim(candidate, "[]")) == nil {
				continue
			}
			if !isTrustedProxy(candidate) {
				return candidate
			}
		}
	}
	return peer
}

// ExternalScheme is the scheme the client used. X-Forwarded-Proto is honored
// only from a trusted proxy.
func ExternalScheme(r *http.Request) string {
	if isTrustedProxy(peerIP(r)) {
		if proto := strings.TrimSpace(strings.Split(r.Header.Get("X-Forwarded-Proto"), ",")[0]); proto == "http" || proto == "https" {
			return proto
		}
	}
	if r.TLS != nil {
		return "https"
	}
	return "http"
}

// ExternalHost is the host the client used. X-Forwarded-Host is honored only
// from a trusted proxy.
func ExternalHost(r *http.Request) string {
	if isTrustedProxy(peerIP(r)) {
		if host := strings.TrimSpace(strings.Split(r.Header.Get("X-Forwarded-Host"), ",")[0]); host != "" {
			return host
		}
	}
	return r.Host
}

// ExternallySecure reports whether the public URL is HTTPS, including TLS
// terminated at a trusted proxy.
func ExternallySecure(r *http.Request) bool {
	return ExternalScheme(r) == "https"
}

// BucketIP returns the rate-limiting key for an IP address.
// IPv4 addresses return verbatim. IPv6 addresses are bucketed into their
// /64 routing prefix to mitigate rotation bypass.
func BucketIP(ipStr string) string {
	ip := net.ParseIP(strings.TrimSpace(ipStr))
	if ip == nil {
		return ipStr
	}
	if ip.To4() != nil {
		return ip.String()
	}
	mask := net.CIDRMask(64, 128)
	return ip.Mask(mask).String() + "/64"
}
