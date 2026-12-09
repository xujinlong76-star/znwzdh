// Pinned egress proxy for Chromium (prototype, Draft PR #503).
//
// Only public targets, port 443 (CONNECT) or 80 (plain HTTP). DNS answers are
// validated before dialing and the dial always uses the validated IP, so a
// rebinding answer cannot redirect the connection. Defaults are loopback-only
// (LISTEN_ADDR override is explicit); upstream responses are capped at 32 MiB
// and CONNECT tunnels get a 30-minute absolute lifetime.
package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/netip"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

// maxUpstreamResponseBytes caps a plain-HTTP upstream body (SEC-26/SSRF-25):
// the proxy truncates past this point instead of streaming unbounded bytes.
const maxUpstreamResponseBytes = 32 << 20

// maxTunnelLifetime bounds a CONNECT tunnel: a stalled peer cannot hold a
// connection (and its file descriptors) forever.
const maxTunnelLifetime = 30 * time.Minute

// maxConcurrentTunnels bounds simultaneous CONNECT tunnels (SEC-26/R3-34):
// each tunnel holds two sockets plus two copy goroutines for up to
// maxTunnelLifetime; without a cap one client can exhaust file descriptors.
const maxConcurrentTunnels = 64

type Resolver interface {
	LookupNetIP(context.Context, string, string) ([]netip.Addr, error)
}

type Proxy struct {
	resolver    Resolver
	dialer      net.Dialer
	dialContext func(context.Context, string, string) (net.Conn, error)
	// tunnelSlots bounds concurrent CONNECT tunnels (R3-34); see serveConnect.
	tunnelSlots chan struct{}
}

func NewProxy(resolver Resolver) *Proxy {
	p := &Proxy{resolver: resolver, dialer: net.Dialer{Timeout: 8 * time.Second, KeepAlive: 30 * time.Second}, tunnelSlots: make(chan struct{}, maxConcurrentTunnels)}
	p.dialContext = p.dialer.DialContext
	return p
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
	ip = ip.Unmap()
	if !ip.IsValid() || !ip.IsGlobalUnicast() || ip.IsPrivate() ||
		ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() ||
		ip.IsMulticast() || ip.IsUnspecified() {
		return false
	}
	// IANA special-purpose/documentation/benchmark ranges are not valid targets.
	// R3-34: ORCHIDv1 (2001:10::/28) is NOT covered by 2001::/23 (the /23
	// diverges at bit 23) and IsGlobalUnicast lets it through, so it needs
	// an explicit entry; same for AS112 (192.31.196.0/24) and discard-only
	// 100::/64 (RFC 6666).
	blocked := []string{
		"0.0.0.0/8", "100.64.0.0/10", "192.0.0.0/24", "192.0.2.0/24",
		"192.31.196.0/24", "192.52.193.0/24", "192.88.99.0/24", "192.175.48.0/24", "198.18.0.0/15", "198.51.100.0/24",
		"203.0.113.0/24", "224.0.0.0/4", "240.0.0.0/4", "100::/64",
		"::/96", "fec0::/10", "2001:db8::/32", "3fff::/20", "2001::/23",
		"2001:10::/28", "2001:20::/28", "2001:4:112::/48", "2620:4f:8000::/48",
		"2002::/16", "64:ff9b::/96", "64:ff9b:1::/48",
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
	// Request log: method + target host only. Never the path, query, or any
	// credential (absolute-form userinfo is rejected below before use).
	log.Printf("%s %s", r.Method, r.Host)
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
	// Bound concurrent tunnels (R3-34): acquire before dialing; the slot is
	// held until the tunnel ends (serveConnect blocks in tunnel()). At the
	// cap, reject with 503 instead of letting one client hold unbounded
	// 30-minute tunnels and exhaust file descriptors.
	select {
	case p.tunnelSlots <- struct{}{}:
		defer func() { <-p.tunnelSlots }()
	default:
		http.Error(w, "too many concurrent tunnels", http.StatusServiceUnavailable)
		return
	}
	upstream, err := p.dialContext(r.Context(), "tcp", net.JoinHostPort(ip.String(), port))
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
	tunnel(&bufferedConn{Conn: client, reader: rw.Reader}, upstream)
}

type bufferedConn struct {
	net.Conn
	reader *bufio.Reader
}

func (c *bufferedConn) Read(p []byte) (int, error) {
	return c.reader.Read(p)
}

func tunnel(client, upstream net.Conn) {
	deadline := time.Now().Add(maxTunnelLifetime)
	_ = client.SetDeadline(deadline)
	_ = upstream.SetDeadline(deadline)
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
			return p.dialContext(ctx, network, net.JoinHostPort(ip.String(), port))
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
	// Bounded body: stream at most maxUpstreamResponseBytes+1 bytes, then stop.
	// The status line is already sent, so over-limit can only be truncated,
	// never retracted — the cap still bounds bandwidth and downstream buffering.
	n, _ := io.CopyN(w, response.Body, maxUpstreamResponseBytes+1)
	if n > maxUpstreamResponseBytes {
		log.Printf("upstream response from %s exceeded %d bytes, truncated", host, maxUpstreamResponseBytes)
	}
}

func removeHopHeaders(header http.Header) {
	for _, key := range []string{"Connection", "Proxy-Connection", "Keep-Alive", "Proxy-Authenticate", "TE", "Trailer", "Transfer-Encoding", "Upgrade"} {
		header.Del(key)
	}
}

// listenAddr returns the bind address: explicit LISTEN_ADDR wins, otherwise
// loopback-only. The proxy must never listen on all interfaces by default —
// it is a privileged egress path, not a public service.
func listenAddr() string {
	if v := strings.TrimSpace(getenv("LISTEN_ADDR")); v != "" {
		return v
	}
	return "127.0.0.1:3128"
}

func main() {
	addr := listenAddr()
	proxy := NewProxy(net.DefaultResolver)
	server := &http.Server{Addr: addr, Handler: proxy, ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 32 << 10}
	log.Printf("egress proxy listening on %s", addr)
	if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(fmt.Errorf("proxy server: %w", err))
	}
}

func getenv(key string) string {
	return os.Getenv(key)
}

