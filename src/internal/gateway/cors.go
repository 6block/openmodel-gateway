package gateway

import (
	"net/http"
	"strings"
)

// cors.go lets a web page on another origin call the API straight from the
// browser (gateway.cors.enabled).
//
// The API authenticates with an Authorization: Bearer header, never a cookie, so a
// browser does not attach credentials on its own: a cross-origin page can only
// spend a key it already holds. That is why the policy is a plain wildcard — an
// origin allow-list would not protect a key a page embeds in its own source, and
// would block the intended use: a page where each visitor signs with their own
// wallet and spends their own balance.
//
// Scope: every /v1/ route (inference, catalog, registration, keys, me). Paths
// outside /v1/ (the embedded web UI assets) are left untouched. Credentials mode
// is never enabled; Allow-Origin is "*" and no cookie is ever read.

const (
	corsAllowMethods = "GET, POST, DELETE, OPTIONS"
	// Request headers a client legitimately sends. Content-Type covers JSON and
	// multipart uploads; X-Session-Id is the affinity hint; X-OM-Receipt-Req asks
	// for the streaming receipt event.
	corsAllowHeaders = "Authorization, Content-Type, X-Session-Id, X-OM-Receipt-Req, X-Request-ID"
	// Response headers a browser script may read. Without this list fetch() hides
	// them, and a page could neither verify its receipt nor honour Retry-After.
	corsExposeHeaders = "X-OM-Receipt, X-Request-ID, X-Session-Key, Retry-After"
	corsMaxAgeSec     = "600"
)

// withCORS wraps the gateway mux. Disabled = the mux unchanged, byte for byte.
func withCORS(enabled bool, next http.Handler) http.Handler {
	if !enabled {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Path, "/v1/") {
			next.ServeHTTP(w, r)
			return
		}
		h := w.Header()
		h.Set("Access-Control-Allow-Origin", "*")
		h.Set("Access-Control-Expose-Headers", corsExposeHeaders)
		h.Add("Vary", "Origin")
		// A preflight is an OPTIONS request carrying Access-Control-Request-Method.
		// Answer it here: the handlers behind are POST/GET only and would 405 it,
		// which the browser reports as a CORS failure.
		if r.Method == http.MethodOptions && r.Header.Get("Access-Control-Request-Method") != "" {
			h.Set("Access-Control-Allow-Methods", corsAllowMethods)
			h.Set("Access-Control-Allow-Headers", corsAllowHeaders)
			h.Set("Access-Control-Max-Age", corsMaxAgeSec)
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}
