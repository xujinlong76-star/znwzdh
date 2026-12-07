package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/netip"
	"strconv"
	"strings"
	"sync"
	"time"
)

type Resolver interface {
	LookupNetIP(context.Context, string, string) ([]netip.Addr, error)
}

type Proxy struct {
	resolver Resolver
	dialer   net.Dialer
}

func NewProxy(resolver Resolver) *Proxy {
	return &Proxy{resolver: resolver, dialer: net.Dialer{Timeout: 8 * time.Second, KeepAlive: 30 * time.Second}}
}

func (p *Proxy) resolvePublic(ctx context.Context, host string) (netip.Addr, error) {
	host = strings.TrimSuffix(strings.ToLower(strings.TrimSpace(host)), ".")
	if host == "" || strings.ContainsAny(host, "%/@\\\\") ||
		strings.HasSuffix(host, ".localhost") || host == "localhost" ||
		strings.HasSuffix(host, ".local") || strings.HasSuffix(host, ".internal") ||
		host == "metadata.google.internal" {
		return netip.Addr{}, errors.New("blocked hostname")
	}
	if ip, err := netip.ParseAddr(host); err == nil {
		ip = ip.Unmap()
		if !isPublicIP(ip) {
			return netip.Addr{}, errors.New("blocked IP literal")
		}
		return ip, nil
	}
	ips, err := p.resolver.LookupNetIP(ctx, "ip", host)
	if err != nil || len(ips) == 0 {
		return netip.Addr{}, errors.New("DNS resolution failed")
	}
	// Reject the entire answer if any address is unsafe. Do not let Happy Eyeballs
	// or a later lookup choose an address that was not part of this validation.
	for _, candidate := range ips {
		if !isPublicIP(candidate.Unmap()) {
			return netip.Addr{}, errors.New("DNS answer contains a non-public address")
		}
	}
	return ips[0].Unmap(), nil
}

func isPublicIP(ip netip.Addr) bool {
	if !ip.IsValid() || !ip.IsGlobalUnicast() || ip.IsPrivate() ||
		ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() ||
		ip.IsMulticast() || ip.IsUnspecified() {
		return false
	}
	// IANA special-purpose/documentation/benchmark ranges are not valid targets.
	blocked := []string{
		"0.0.0.0/8", "100.64.0.0/10", "192.0.0.0/24", "192.0.2.0/24",
		"198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/4",
		"240.0.0.0/4", "2001:db8::/32", "2001::/23", "2002::/16",
	}
	for _, cidr := range blocked {
		if prefix, err := netip.ParsePrefix(cidr); err == nil && prefix.Contains(ip) {
			return false
		}
	}
	return true
}

func splitTarget(authority, defaultPort string) (string, string, error) {
	host, port, err := net.SplitHostPort(authority)
	if err != nil {
		if strings.Contains(err.Error(), "missing port in address") && !strings.HasPrefix(authority, "[") {
			host, port = authority, defaultPort
		} else {
			return "", "", errors.New("invalid target authority")
		}
	}
	n, err := strconv.Atoi(port)
	if err != nil || n < 1 || n > 65535 {
		return "", "", errors.New("invalid target port")
	}
	return host, port, nil
}

func (p *Proxy) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodConnect {
		p.serveConnect(w, r)
		return
	}
	p.serveHTTP(w, r)
}

func (p *Proxy) serveConnect(w http.ResponseWriter, r *http.Request) {
	host, port, err := splitTarget(r.Host, "443")
	if err != nil || port != "443" {
		http.Error(w, "CONNECT target rejected", http.StatusForbidden)
		return
	}
	ip, err := p.resolvePublic(r.Context(), host)
	if err != nil {
		http.Error(w, "CONNECT target rejected", http.StatusForbidden)
		return
	}
	upstream, err := p.dialer.DialContext(r.Context(), "tcp", net.JoinHostPort(ip.String(), port))
	if err != nil {
		http.Error(w, "upstream unavailable", http.StatusBadGateway)
		return
	}
	hijacker, ok := w.(http.Hijacker)
	if !ok {
		_ = upstream.Close()
		http.Error(w, "hijacking unsupported", http.StatusInternalServerError)
		return
	}
	client, rw, err := hijacker.Hijack()
	if err != nil {
		_ = upstream.Close()
		return
	}
	_, _ = rw.WriteString("HTTP/1.1 200 Connection Established\r\n\r\n")
	if err := rw.Flush(); err != nil {
		_ = client.Close()
		_ = upstream.Close()
		return
	}
	tunnel(client, upstream)
}

func tunnel(client, upstream net.Conn) {
	var once sync.Once
	closeBoth := func() { once.Do(func() { _ = client.Close(); _ = upstream.Close() }) }
	done := make(chan struct{}, 2)
	go func() { _, _ = io.Copy(upstream, client); done <- struct{}{} }()
	go func() { _, _ = io.Copy(client, upstream); done <- struct{}{} }()
	<-done
	closeBoth()
	<-done
}

func (p *Proxy) serveHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL == nil || r.URL.Scheme != "http" || r.URL.Host == "" || r.URL.User != nil ||
		r.Header.Get("Upgrade") != "" {
		http.Error(w, "only absolute-form HTTP requests are supported", http.StatusBadRequest)
		return
	}
	host, port, err := splitTarget(r.URL.Host, "80")
	if err != nil || port != "80" {
		http.Error(w, "HTTP target rejected", http.StatusForbidden)
		return
	}
	ip, err := p.resolvePublic(r.Context(), host)
	if err != nil {
		http.Error(w, "HTTP target rejected", http.StatusForbidden)
		return
	}
	target := r.Clone(r.Context())
	target.RequestURI = ""
	target.Header = r.Header.Clone()
	target.Header.Del("Proxy-Authorization")
	target.Header.Del("Proxy-Connection")
	removeHopHeaders(target.Header)
	transport := &http.Transport{
		DisableKeepAlives: true,
		ResponseHeaderTimeout: 15 * time.Second,
		DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return p.dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
		},
	}
	defer transport.CloseIdleConnections()
	response, err := transport.RoundTrip(target)
	if err != nil {
		http.Error(w, "upstream unavailable", http.StatusBadGateway)
		return
	}
	defer response.Body.Close()
	removeHopHeaders(response.Header)
	for key, values := range response.Header {
		for _, value := range values {
			w.Header().Add(key, value)
		}
	}
	w.WriteHeader(response.StatusCode)
	_, _ = io.Copy(w, response.Body)
}

func removeHopHeaders(header http.Header) {
	for _, key := range []string{"Connection", "Proxy-Connection", "Keep-Alive", "Proxy-Authenticate", "TE", "Trailer", "Transfer-Encoding", "Upgrade"} {
		header.Del(key)
	}
}

func main() {
	addr := ":3128"
	if v := strings.TrimSpace(getenv("LISTEN_ADDR")); v != "" {
		addr = v
	}
	proxy := NewProxy(net.DefaultResolver)
	server := &http.Server{Addr: addr, Handler: proxy, ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 60 * time.Second}
	log.Printf("egress proxy listening on %s", addr)
	if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(fmt.Errorf("proxy server: %w", err))
	}
}

func getenv(key string) string {
	v, _ := lookupEnv(key)
	return v
}

var lookupEnv = func(key string) (string, bool) {
	return syscallGetenv(key)
}

var syscallGetenv = func(key string) (string, bool) {
	return "", false
}

// Keep the reverse-proxy type referenced in compile-time checks: HTTP forwarding
// is intentionally implemented with a per-request pinned Transport instead.
var _ = (*httputil.ReverseProxy)(nil)
