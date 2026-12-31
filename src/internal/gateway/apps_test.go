package gateway

import (
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"openmodel/sp-state-agent/internal/config"
)

func appsGateway(t *testing.T, enabled bool) *httptest.Server {
	t.Helper()
	gw, _, _ := newTestGateway(t)
	gw.appsEnabled = enabled
	srv := httptest.NewServer(gw.Handler())
	t.Cleanup(srv.Close)
	return srv
}

func get(t *testing.T, url string) (int, string, string) {
	t.Helper()
	resp, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b := new(strings.Builder)
	if _, err := io.Copy(b, resp.Body); err != nil {
		t.Fatal(err)
	}
	return resp.StatusCode, b.String(), resp.Header.Get("Content-Type")
}

func TestAppsDisabledByDefault(t *testing.T) {
	srv := appsGateway(t, false)
	for _, p := range []string{"/apps/", "/studio/", "/voice/", "/apps/shared/app.js"} {
		if code, _, _ := get(t, srv.URL+p); code != http.StatusNotFound {
			t.Fatalf("%s = %d with apps off, want 404", p, code)
		}
	}
}

func TestAppsServePages(t *testing.T) {
	srv := appsGateway(t, true)
	for p, want := range map[string]string{
		"/apps/":                  "Apps on OpenModel",
		"/studio/":                "Write an illustrated story",
		"/studio/app.js":          "storySchema",
		"/voice/":                 "Talk to an assistant",
		"/voice/app.js":           "startRecording",
		"/apps/shared/app.js":     "export async function deposit",
		"/apps/shared/account.js": "mountAccount",
		"/apps/shared/app.css":    "--accent",
		"/apps/shared/icon.svg":   "<svg",
	} {
		code, body, ct := get(t, srv.URL+p)
		if code != http.StatusOK {
			t.Fatalf("%s = %d, want 200", p, code)
		}
		if !strings.Contains(body, want) {
			t.Fatalf("%s does not contain %q", p, want)
		}
		if strings.HasSuffix(p, ".js") && !strings.Contains(ct, "javascript") {
			t.Fatalf("%s content-type = %q", p, ct)
		}
	}
}

// The app pages are same-origin assets: no CORS headers even with cors.enabled,
// because they are not API endpoints (a page fetching them needs no preflight).
func TestAppsNotCoveredByCORS(t *testing.T) {
	gw, _, _ := newTestGateway(t)
	gw.appsEnabled = true
	gw.corsEnabled = true
	srv := httptest.NewServer(gw.Handler())
	defer srv.Close()
	resp, err := http.Get(srv.URL + "/studio/index.html")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if h := resp.Header.Get("Access-Control-Allow-Origin"); h != "" {
		t.Fatalf("app asset carries CORS header %q", h)
	}
}

func TestAppsConfigWiring(t *testing.T) {
	gw, _, _ := newTestGateway(t)
	if gw.appsEnabled {
		t.Fatal("apps must be off by default")
	}
	on := New(gw.registry, config.GatewayConfig{AppsEnabled: true}, testLogger())
	if !on.appsEnabled {
		t.Fatal("apps_enabled not wired")
	}
}

// The apps are meant to be copied to other sites, and everything a visitor needs (key,
// deposit, proof) happens on the app's own page. So no file may point at the site root:
// that is the gateway's web chat here, and nothing at all elsewhere.
func TestAppsAreSelfContained(t *testing.T) {
	err := fs.WalkDir(webappsFS, "webapps", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		b, err := webappsFS.ReadFile(p)
		for _, bad := range []string{`href="/`, `src="/`, `from "/`, "web chat to"} {
			if strings.Contains(string(b), bad) {
				t.Errorf("%s contains %q", p, bad)
			}
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}
