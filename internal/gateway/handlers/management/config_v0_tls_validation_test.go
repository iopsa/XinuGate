package management

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

// FASE 1 (audit P0 28 Nov 2026): PutConfigYAML (PUT /v0/management/config.yaml)
// used to persist a document with TLS enabled and no cert/key pair, which
// bricks the next restart. It must run the same ValidateV8Config check the
// v8 path runs, before writing.
func TestPutConfigYAMLRejectsTLSWithoutCert(t *testing.T) {
	base := "config-version: 8\n" +
		"server:\n" +
		"  port: 20128\n" +
		"  tls:\n" +
		"    enable: true\n" +
		"observability:\n" +
		"  logs:\n" +
		"    debug: false\n" +
		"    logging-to-file: false\n" +
		"  usage:\n" +
		"    usage-statistics-enabled: false\n" +
		"routing:\n" +
		"  retry:\n" +
		"    request-retry: 3\n"
	cases := []struct {
		name       string
		doc        string
		wantStatus int
	}{
		{
			name:       "tls on without cert and key",
			doc:        base,
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "tls on with cert but no key",
			doc:        strings.Replace(base, "    enable: true\n", "    enable: true\n    cert: /tmp/cert.pem\n", 1),
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "tls on with key but no cert",
			doc:        strings.Replace(base, "    enable: true\n", "    enable: true\n    key: /tmp/key.pem\n", 1),
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "tls on with cert and key",
			doc:        strings.Replace(base, "    enable: true\n", "    enable: true\n    cert: /tmp/cert.pem\n    key: /tmp/key.pem\n", 1),
			wantStatus: http.StatusOK,
		},
		{
			name:       "tls off without cert and key",
			doc:        strings.Replace(base, "    enable: true\n", "    enable: false\n", 1),
			wantStatus: http.StatusOK,
		},
		{
			// The TLS check applies to legacy layouts too, while the
			// layout itself must still be accepted (v0 preserves it).
			name:       "legacy doc with tls on without cert and key",
			doc:        "# Keep this comment\ncodex: {response-steering: true}\nserver:\n  tls:\n    enable: true\n",
			wantStatus: http.StatusBadRequest,
		},
		{
			name:       "legacy doc with tls off",
			doc:        "# Keep this comment\ncodex: {response-steering: true}\nserver:\n  tls:\n    enable: false\n",
			wantStatus: http.StatusOK,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h, _, src := newSettingsRoundTripHandler(t, settingsRoundTripDoc, map[string]string{
				"usage_statistics_enabled": "false",
				"debug":                    "false",
				"request_retry":            "3",
			})
			before := docText(t, src)
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			c.Request = httptest.NewRequest(http.MethodPut, "/v0/management/config.yaml", strings.NewReader(tc.doc))
			c.Request.Header.Set("Content-Type", "application/yaml")
			h.PutConfigYAML(c)
			if w.Code != tc.wantStatus {
				t.Fatalf("PUT status = %d, want %d, body = %s", w.Code, tc.wantStatus, w.Body.String())
			}
			if tc.wantStatus != http.StatusOK {
				if !strings.Contains(w.Body.String(), "tls") {
					t.Fatalf("rejection body = %s, want it to mention tls", w.Body.String())
				}
				if after := docText(t, src); after != before {
					t.Fatalf("rejected PUT changed the stored document")
				}
			}
		})
	}
}
