package gateway

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// The request id reaches the client exactly once, streaming or not, even when the
// worker echoes the header: a browser joins duplicates into "req-x, req-x", which is
// useless as the key of a receipt proof.
func TestRequestIDSentOnce(t *testing.T) {
	gw, registry, backend := newTestGateway(t)
	backend.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Request-ID", r.Header.Get("X-Request-ID"))
		body, _ := io.ReadAll(r.Body)
		if strings.Contains(string(body), `"stream":true`) {
			w.Header().Set("Content-Type", "text/event-stream")
			io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"hi\"},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":1,\"completion_tokens\":1,\"total_tokens\":2}}\n\ndata: [DONE]\n\n")
			return
		}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"choices":[{"message":{"role":"assistant","content":"hi"},"finish_reason":"stop"}]}`)
	})
	registry.UpdateState("w1", "GPU_STATE_AVAILABLE", "running", 0, "test-model", 1)
	srv := httptest.NewServer(gw.Handler())
	t.Cleanup(srv.Close)

	for _, stream := range []string{"false", "true"} {
		resp, err := http.Post(srv.URL+"/v1/chat/completions", "application/json",
			strings.NewReader(`{"model":"test-model","messages":[{"role":"user","content":"x"}],"stream":`+stream+`}`))
		if err != nil {
			t.Fatal(err)
		}
		io.Copy(io.Discard, resp.Body)
		resp.Body.Close()
		if ids := resp.Header.Values("X-Request-ID"); len(ids) != 1 || !strings.HasPrefix(ids[0], "req-") {
			t.Errorf("stream=%s: X-Request-ID = %q, want one id", stream, ids)
		}
	}
}
