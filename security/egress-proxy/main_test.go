package main

import (
	"bufio"
	"fmt"
	"context"
	"io"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"net/netip"
	"testing"
)

type fakeResolver struct {
	ips []netip.Addr
	err error
}

func (f fakeResolver) LookupNetIP(context.Context, string, string) ([]netip.Addr, error) {
	return f.ips, f.err
}

func TestIsPublicIP(t *testing.T) {
	cases := []struct {
		ip string
		ok bool
	}{
		{"8.8.8.8", true},
		{"1.1.1.1", true},
		{"127.0.0.1", false},
		{"10.0.0.1", false},
		{"169.254.169.254", false},
		{"192.0.2.1", false},
		{"192.31.196.1", false},
		{"192.52.193.1", false},
		{"192.88.99.1", false},
		{"192.175.48.1", false},
		{"198.18.0.1", false},
		{"100.64.0.1", false},
		{"::1", false},
		{"fc00::1", false},
		{"fe80::1", false},
		{"2001:db8::1", false},
		{"3fff::1", false},
		{"2001:10::1", false},
		{"2001:2::1", false},
		{"2001::1", false},
		{"100::1", false},
		{"2001:20::1", false},
		{"2001:4:112::1", false},
		{"2620:4f:8000::1", false},
		{"fec0::1", false},
		{"::8.8.8.8", false},
		{"64:ff9b::808:808", false},
		{"64:ff9b:1::1", false},
		{"::ffff:127.0.0.1", false},
		{"2606:4700:4700::1111", true},
	}
	for _, tc := range cases {
		t.Run(tc.ip, func(t *testing.T) {
			ip := netip.MustParseAddr(tc.ip)
			if got := isPublicIP(ip); got != tc.ok {
				t.Fatalf("isPublicIP(%s) = %v, want %v", tc.ip, got, tc.ok)
			}
		})
	}
}

func TestResolvePublicRejectsMixedDNSAnswer(t *testing.T) {
	proxy := NewProxy(fakeResolver{ips: []netip.Addr{
		netip.MustParseAddr("8.8.8.8"),
		netip.MustParseAddr("127.0.0.1"),
	}})
	if _, err := proxy.resolvePublic(context.Background(), "rebind.example"); err == nil {
		t.Fatal("expected mixed public/private DNS answer to be rejected")
	}
}

func TestResolvePublicPinsValidatedAddress(t *testing.T) {
	want := netip.MustParseAddr("8.8.8.8")
	proxy := NewProxy(fakeResolver{ips: []netip.Addr{want}})
	got, err := proxy.resolvePublic(context.Background(), "public.example")
	if err != nil {
		t.Fatal(err)
	}
	if got != want {
		t.Fatalf("got %s, want %s", got, want)
	}
}

func TestResolvePublicRejectsPrivateNames(t *testing.T) {
	proxy := NewProxy(fakeResolver{err: errors.New("should not resolve")})
	for _, host := range []string{"localhost", "foo.localhost", "router.local", "service.internal", "metadata.google.internal"} {
		if _, err := proxy.resolvePublic(context.Background(), host); err == nil {
			t.Fatalf("expected %q to be rejected", host)
		}
	}
}

func TestConnectRejectsNon443BeforeDial(t *testing.T) {
	proxy := NewProxy(fakeResolver{ips: []netip.Addr{netip.MustParseAddr("8.8.8.8")}})
	req := httptest.NewRequest(http.MethodConnect, "http://public.example:8443", nil)
	req.Host = "public.example:8443"
	rec := httptest.NewRecorder()
	proxy.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("got status %d, want 403", rec.Code)
	}
}

func TestConnectRejectsWhenTunnelSlotsExhausted(t *testing.T) {
	proxy := NewProxy(fakeResolver{ips: []netip.Addr{netip.MustParseAddr("8.8.8.8")}})
	for i := 0; i < maxConcurrentTunnels; i++ {
		proxy.tunnelSlots <- struct{}{}
	}
	// 503 must come before any dial: no real network is touched.
	req := httptest.NewRequest(http.MethodConnect, "http://public.example:443", nil)
	req.Host = "public.example:443"
	rec := httptest.NewRecorder()
	proxy.ServeHTTP(rec, req)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("got status %d, want 503", rec.Code)
	}
}

func TestSplitTarget(t *testing.T) {
	host, port, err := splitTarget("example.com", "443")
	if err != nil || host != "example.com" || port != "443" {
		t.Fatalf("unexpected target parse: %q %q %v", host, port, err)
	}
	host, port, err = splitTarget(net.JoinHostPort("2001:4860:4860::8888", "443"), "443")
	if err != nil || host != "2001:4860:4860::8888" || port != "443" {
		t.Fatalf("unexpected IPv6 target parse: %q %q %v", host, port, err)
	}
}

func TestConnectDialsValidatedIPNotHostname(t *testing.T) {
	validatedIP := netip.MustParseAddr("8.8.8.8")
	proxy := NewProxy(fakeResolver{ips: []netip.Addr{validatedIP}})
	dialedAddress := make(chan string, 1)
	upstreamPeer := make(chan net.Conn, 1)
	proxy.dialContext = func(_ context.Context, network, address string) (net.Conn, error) {
		if network != "tcp" {
			t.Fatalf("network = %q, want tcp", network)
		}
		dialedAddress <- address
		client, upstream := net.Pipe()
		upstreamPeer <- upstream
		return client, nil
	}
	server := httptest.NewServer(proxy)
	defer server.Close()

	conn, err := net.Dial("tcp", strings.TrimPrefix(server.URL, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	_, _ = fmt.Fprintf(conn, "CONNECT public.example:443 HTTP/1.1\r\nHost: public.example:443\r\n\r\n")
	response, err := http.ReadResponse(bufio.NewReader(conn), &http.Request{Method: http.MethodConnect})
	dialAddress := <-dialedAddress
	peer := <-upstreamPeer
	_ = conn.Close()
	_ = peer.Close()
	if err != nil {
		t.Fatal(err)
	}
	if response.StatusCode != http.StatusOK {
		t.Fatalf("CONNECT status = %d, want 200", response.StatusCode)
	}
	if dialAddress != "8.8.8.8:443" {
		t.Fatalf("dialed %q, want pinned IP 8.8.8.8:443", dialAddress)
	}
}

func TestHTTPProxyRejectsMixedDNSAnswer(t *testing.T) {
	proxy := NewProxy(fakeResolver{ips: []netip.Addr{
		netip.MustParseAddr("1.1.1.1"),
		netip.MustParseAddr("10.0.0.1"),
	}})
	req := httptest.NewRequest(http.MethodGet, "http://rebind.example/resource", nil)
	rec := httptest.NewRecorder()
	proxy.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("got status %d, want 403", rec.Code)
	}
}

func TestHTTPProxyDialsValidatedIPNotHostname(t *testing.T) {
	validatedIP := netip.MustParseAddr("8.8.8.8")
	proxy := NewProxy(fakeResolver{ips: []netip.Addr{validatedIP}})
	var dialAddress string
	proxy.dialContext = func(_ context.Context, network, address string) (net.Conn, error) {
		if network != "tcp" {
			t.Fatalf("network = %q, want tcp", network)
		}
		dialAddress = address
		client, server := net.Pipe()
		go func() {
			defer server.Close()
			req, err := http.ReadRequest(bufio.NewReader(server))
			if err != nil { return }
			if req.Host != "public.example" { t.Errorf("upstream Host = %q", req.Host) }
			_, _ = io.WriteString(server, "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
		}()
		return client, nil
	}
	req := httptest.NewRequest(http.MethodGet, "http://public.example/resource", nil)
	rec := httptest.NewRecorder()
	proxy.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != "ok" {
		t.Fatalf("unexpected response: status=%d body=%q", rec.Code, rec.Body.String())
	}
	if dialAddress != "8.8.8.8:80" {
		t.Fatalf("dialed %q, want pinned IP 8.8.8.8:80", dialAddress)
	}
}

func TestListenAddrDefaultsToLoopback(t *testing.T) {
	t.Setenv("LISTEN_ADDR", "")
	if got := listenAddr(); got != "127.0.0.1:3128" {
		t.Fatalf("listenAddr() = %q, want loopback default 127.0.0.1:3128", got)
	}
	t.Setenv("LISTEN_ADDR", "  127.0.0.1:4000  ")
	if got := listenAddr(); got != "127.0.0.1:4000" {
		t.Fatalf("listenAddr() = %q, want explicit override 127.0.0.1:4000", got)
	}
}

