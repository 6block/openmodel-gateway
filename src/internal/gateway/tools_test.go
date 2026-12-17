package gateway

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestToolRequestParam(t *testing.T) {
	cases := []struct {
		body string
		want string
	}{
		{`{"model":"m","messages":[]}`, ""},
		{`{"model":"m","tools":[{"type":"function","function":{"name":"f"}}]}`, "tools"},
		{`{"model":"m","functions":[{"name":"f"}]}`, "functions"},
		{`{"model":"m","tool_choice":"auto"}`, "tool_choice"},
		{`{"model":"m","tool_choice":{"type":"function","function":{"name":"f"}}}`, "tool_choice"},
		{`{"model":"m","function_call":"auto"}`, "function_call"},
		// Asking for nothing passes: frameworks often send these by default.
		{`{"model":"m","tools":[]}`, ""},
		{`{"model":"m","tools":null}`, ""},
		{`{"model":"m","tool_choice":"none"}`, ""},
		{`{"model":"m","tools":[],"tool_choice":"none","functions":null}`, ""},
		{`not json`, ""},
	}
	for _, c := range cases {
		if got := toolRequestParam([]byte(c.body)); got != c.want {
			t.Errorf("%s → %q, want %q", c.body, got, c.want)
		}
	}
}

// End to end: a tools request is refused with 400 naming the parameter, and never
// reaches a worker (no charge, no silent plain-text answer).
func TestToolsRequestRefusedBeforeWorker(t *testing.T) {
	gw, registry, backend := newTestGateway(t)
	var hits atomic.Int32
	backend.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"choices":[{"message":{"role":"assistant","content":"plain"},"finish_reason":"stop"}]}`)
	})
	registry.UpdateState("w1", "GPU_STATE_AVAILABLE", "running", 0, "test-model", 1)
	srv := httptest.NewServer(gw.Handler())
	t.Cleanup(srv.Close)

	for _, tc := range []struct{ body, param string }{
		{`{"model":"test-model","messages":[{"role":"user","content":"weather?"}],"tools":[{"type":"function","function":{"name":"get_weather","parameters":{"type":"object"}}}]}`, "tools"},
		{`{"model":"test-model","messages":[{"role":"user","content":"x"}],"stream":true,"functions":[{"name":"f"}]}`, "functions"},
	} {
		resp, err := http.Post(srv.URL+"/v1/chat/completions", "application/json", strings.NewReader(tc.body))
		if err != nil {
			t.Fatal(err)
		}
		var e struct {
			Error struct{ Message, Type, Param string } `json:"error"`
		}
		json.NewDecoder(resp.Body).Decode(&e)
		resp.Body.Close()
		if resp.StatusCode != http.StatusBadRequest {
			t.Fatalf("%s: status %d, want 400", tc.param, resp.StatusCode)
		}
		if e.Error.Param != tc.param || e.Error.Type != "invalid_request_error" ||
			!strings.Contains(e.Error.Message, "tool calling is not supported") {
			t.Fatalf("%s: error = %+v", tc.param, e.Error)
		}
	}
	if n := hits.Load(); n != 0 {
		t.Fatalf("worker was called %d times; a refused request must not reach it", n)
	}

	// The same request with the tools field empty is served normally.
	resp, err := http.Post(srv.URL+"/v1/chat/completions", "application/json",
		strings.NewReader(`{"model":"test-model","messages":[{"role":"user","content":"x"}],"tools":[],"tool_choice":"none"}`))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || hits.Load() != 1 {
		t.Fatalf("empty tools: status %d, worker hits %d", resp.StatusCode, hits.Load())
	}
}
