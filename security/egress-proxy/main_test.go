package main

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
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
		{"100.64.0.1", false},
		{"::1", false},
		{"fc00::1", false},
		{"fe80::1", false},
		{"2001:db8::1", false},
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
