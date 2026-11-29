package management

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestSetLatestReleaseRequestHeaders(t *testing.T) {
	// The version check reads the public Gitea API: plain JSON, no auth.
	// A GitHub token must never be sent to another host.
	t.Setenv("GITHUB_TOKEN", "release-token")
	t.Setenv("github_token", "")
	t.Setenv("GITSTORE_GIT_TOKEN", "")
	t.Setenv("GITSTORE_GIT_URL", "")

	req := httptest.NewRequest(http.MethodGet, latestReleaseURL, nil)
	setLatestReleaseRequestHeaders(req)

	if got := req.Header.Get("Authorization"); got != "" {
		t.Fatalf("Authorization = %q, want empty", got)
	}
	if got := req.Header.Get("Accept"); got != "application/json" {
		t.Fatalf("Accept = %q, want application/json", got)
	}
	if got := req.Header.Get("User-Agent"); got != latestReleaseUserAgent {
		t.Fatalf("User-Agent = %q, want %q", got, latestReleaseUserAgent)
	}
}

func TestFetchLatestReleaseVersion(t *testing.T) {
	tests := []struct {
		name    string
		status  int
		body    string
		want    string
		wantErr bool
	}{
		{
			name:   "skips draft, returns newest release tag",
			status: http.StatusOK,
			body:   `[{"tag_name":"v0.3.0","name":"draft","draft":true,"assets":[]},{"tag_name":"v0.2.2","name":"XinuGate v0.2.2","draft":false,"assets":[]}]`,
			want:   "v0.2.2",
		},
		{
			name:   "falls back to name when tag is empty",
			status: http.StatusOK,
			body:   `[{"tag_name":"","name":"XinuGate v0.2.1","draft":false,"assets":[]}]`,
			want:   "XinuGate v0.2.1",
		},
		{
			name:    "empty list errors",
			status:  http.StatusOK,
			body:    `[]`,
			wantErr: true,
		},
		{
			name:    "all drafts error",
			status:  http.StatusOK,
			body:    `[{"tag_name":"v0.3.0","name":"draft","draft":true,"assets":[]}]`,
			wantErr: true,
		},
		{
			name:    "upstream 404 errors",
			status:  http.StatusNotFound,
			body:    `{"message":"Not Found"}`,
			wantErr: true,
		},
		{
			name:    "malformed body errors",
			status:  http.StatusOK,
			body:    `not json`,
			wantErr: true,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
				if got := req.Header.Get("Accept"); got != "application/json" {
					t.Errorf("Accept = %q, want application/json", got)
				}
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(tt.status)
				_, _ = w.Write([]byte(tt.body))
			}))
			defer server.Close()

			got, err := fetchLatestReleaseVersion(context.Background(), server.Client(), server.URL)
			if tt.wantErr {
				if err == nil {
					t.Fatalf("fetchLatestReleaseVersion() error = nil, want error")
				}
				return
			}
			if err != nil {
				t.Fatalf("fetchLatestReleaseVersion() error = %v", err)
			}
			if got != tt.want {
				t.Fatalf("fetchLatestReleaseVersion() = %q, want %q", got, tt.want)
			}
		})
	}
}
