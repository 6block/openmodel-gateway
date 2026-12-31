package gateway

import (
	"embed"
	"io/fs"
	"net/http"
)

// apps.go serves the demo applications: /studio (an illustrated story) and
// /voice (a spoken conversation), which share the wallet, key and deposit code
// under /apps/shared. The folder layout equals the URL layout and every link is
// relative, so a copy of webapps/ works on any static host once GATEWAY is set in
// apps/shared/app.js. They exist only when
// gateway.apps_enabled is set; with it off the routes are not registered at all.

//go:embed webapps
var webappsFS embed.FS

// registerApps mounts /apps/ (index and shared code), /studio/ and /voice/.
func (g *Gateway) registerApps(mux *http.ServeMux) {
	sub, err := fs.Sub(webappsFS, "webapps")
	if err != nil { // embed layout is fixed at compile time; impossible in practice
		g.logger.Error("app assets unavailable", "error", err)
		return
	}
	files := noCacheFS(http.FileServerFS(sub))
	for _, prefix := range []string{"/apps/", "/studio/", "/voice/"} {
		mux.Handle("GET "+prefix, files)
	}
}

func noCacheFS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache")
		next.ServeHTTP(w, r)
	})
}
