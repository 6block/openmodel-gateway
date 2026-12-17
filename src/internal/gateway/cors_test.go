package gateway

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"openmodel/sp-state-agent/internal/config"
)

// corsGateway is newTestGateway with gateway.cors set as asked. The worker is
// idle so a real chat request is served end to end through the wrapper.
func corsGateway(t *testing.T, enabled bool) *httptest.Server {
	t.Helper()
	gw, registry, _ := newTestGateway(t)
	gw.corsEnabled = enabled
	registry.UpdateState("w1", "GPU_STATE_AVAILABLE", "running", 0, "test-model", 1)
	srv := httptest.NewServer(gw.Handler())
	t.Cleanup(srv.Close)
	return srv
}

func preflight(t *testing.T, url string) *http.Response {
	t.Helper()
	req, _ := http.NewRequest(http.MethodOptions, url, nil)
	req.Header.Set("Origin", "https://app.example")
	req.Header.Set("Access-Control-Request-Method", "POST")
	req.Header.Set("Access-Control-Request-Headers", "authorization,content-type")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	return resp
}

func TestCORSPreflightAnsweredWhenEnabled(t *testing.T) {
	srv := corsGateway(t, true)
	for _, p := range []string{"/v1/chat/completions", "/v1/images/generations", "/v1/audio/transcriptions",
		"/v1/audio/speech", "/v1/models", "/v1/register", "/v1/keys", "/v1/me"} {
		resp := preflight(t, srv.URL+p)
		if resp.StatusCode != http.StatusNoContent {
			t.Fatalf("%s preflight = %d, want 204", p, resp.StatusCode)
		}
		h := resp.Header
		if h.Get("Access-Control-Allow-Origin") != "*" {
			t.Fatalf("%s allow-origin = %q", p, h.Get("Access-Control-Allow-Origin"))
		}
		for _, want := range []string{"Authorization", "Content-Type", "X-Session-Id"} {
			if !strings.Contains(h.Get("Access-Control-Allow-Headers"), want) {
				t.Fatalf("%s allow-headers %q lacks %s", p, h.Get("Access-Control-Allow-Headers"), want)
			}
		}
		if !strings.Contains(h.Get("Access-Control-Allow-Methods"), "POST") {
			t.Fatalf("%s allow-methods = %q", p, h.Get("Access-Control-Allow-Methods"))
		}
		if h.Get("Access-Control-Allow-Credentials") != "" {
			t.Fatalf("%s must never allow credentials", p)
		}
	}
}

// A real cross-origin request is served normally and the browser may read the
// receipt, request id and Retry-After headers.
func TestCORSActualRequestExposesReceiptHeaders(t *testing.T) {
	srv := corsGateway(t, true)
	req, _ := http.NewRequest(http.MethodPost, srv.URL+"/v1/chat/completions",
		strings.NewReader(`{"model":"test-model","messages":[{"role":"user","content":"hi"}]}`))
	req.Header.Set("Origin", "https://app.example")
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d", resp.StatusCode)
	}
	if resp.Header.Get("Access-Control-Allow-Origin") != "*" {
		t.Fatal("actual response lacks Access-Control-Allow-Origin")
	}
	exp := resp.Header.Get("Access-Control-Expose-Headers")
	for _, want := range []string{"X-OM-Receipt", "X-Request-ID", "Retry-After"} {
		if !strings.Contains(exp, want) {
			t.Fatalf("expose-headers %q lacks %s", exp, want)
		}
	}
}

// Error responses carry the headers too: otherwise a browser sees a 402 or 429 as
// an opaque network failure and cannot show the reason.
func TestCORSHeadersOnErrors(t *testing.T) {
	srv := corsGateway(t, true)
	req, _ := http.NewRequest(http.MethodPost, srv.URL+"/v1/chat/completions", strings.NewReader(`not json`))
	req.Header.Set("Origin", "https://app.example")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest || resp.Header.Get("Access-Control-Allow-Origin") != "*" {
		t.Fatalf("status %d, allow-origin %q", resp.StatusCode, resp.Header.Get("Access-Control-Allow-Origin"))
	}
}

func TestCORSDisabledLeavesResponsesUnchanged(t *testing.T) {
	srv := corsGateway(t, false)
	resp := preflight(t, srv.URL+"/v1/chat/completions")
	if resp.StatusCode != http.StatusMethodNotAllowed {
		t.Fatalf("disabled preflight = %d, want the handler's own 405", resp.StatusCode)
	}
	if resp.Header.Get("Access-Control-Allow-Origin") != "" {
		t.Fatal("disabled: no CORS headers expected")
	}
}

// Web UI assets and anything outside /v1/ are not part of the cross-origin API.
func TestCORSScopedToV1(t *testing.T) {
	g := webuiTestGateway(t)
	g.corsEnabled = true
	srv := httptest.NewServer(g.Handler())
	defer srv.Close()
	req, _ := http.NewRequest(http.MethodGet, srv.URL+"/app.js", nil)
	req.Header.Set("Origin", "https://app.example")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || resp.Header.Get("Access-Control-Allow-Origin") != "" {
		t.Fatalf("/app.js: status %d, allow-origin %q", resp.StatusCode, resp.Header.Get("Access-Control-Allow-Origin"))
	}
}

// The config key reaches the gateway.
func TestCORSConfigWiring(t *testing.T) {
	gw, _, _ := newTestGateway(t)
	if gw.corsEnabled {
		t.Fatal("default must be off")
	}
	logger := testLogger()
	on := New(gw.registry, config.GatewayConfig{RequestTimeoutSec: 10, CORS: config.CORSConfig{Enabled: true}}, logger)
	on.queueTimeout = time.Second
	if !on.corsEnabled {
		t.Fatal("gateway.cors.enabled not wired")
	}
}
