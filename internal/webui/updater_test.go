package webui

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"xinugate/internal/config"
)

type githubAssetTransport func(*http.Request) (*http.Response, error)

func (f githubAssetTransport) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

func TestFetchLatestAssetSetsGitHubAuthorization(t *testing.T) {
	t.Setenv("GITHUB_TOKEN", "asset-token")
	t.Setenv("GITSTORE_GIT_TOKEN", "")
	t.Setenv("GITSTORE_GIT_URL", "")

	var authorization string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		authorization = req.Header.Get("Authorization")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"assets":[{"name":"management.html","browser_download_url":"https://example.com/management.html","digest":"sha256:abc123"}]}`))
	}))
	defer server.Close()

	asset, remoteHash, err := fetchLatestAsset(t.Context(), server.Client(), server.URL)
	if err != nil {
		t.Fatalf("fetchLatestAsset() error = %v", err)
	}
	if authorization != "" {
		t.Fatal("token leaked to non-GitHub release URL")
	}
	client := &http.Client{Transport: githubAssetTransport(func(req *http.Request) (*http.Response, error) {
		if req.Header.Get("Authorization") != "Bearer asset-token" {
			t.Fatal("GitHub API token missing")
		}
		return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(`{"assets":[{"name":"management.html","digest":"sha256:abc123"}]}`))}, nil
	})}
	if _, _, errGitHub := fetchLatestAsset(t.Context(), client, "https://api.github.com/repos/owner/repo/releases/latest"); errGitHub != nil {
		t.Fatal(errGitHub)
	}
	if asset == nil || asset.Name != managementAssetName {
		t.Fatalf("asset = %#v, want %q", asset, managementAssetName)
	}
	if remoteHash != "abc123" {
		t.Fatalf("remoteHash = %q, want %q", remoteHash, "abc123")
	}
}

func TestFetchLatestAssetOmitsAuthorizationWithoutToken(t *testing.T) {
	t.Setenv("GITHUB_TOKEN", "")
	t.Setenv("github_token", "")
	t.Setenv("GITSTORE_GIT_TOKEN", "")
	t.Setenv("GITSTORE_GIT_URL", "")

	var authorization string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		authorization = req.Header.Get("Authorization")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"assets":[{"name":"management.html","browser_download_url":"https://example.com/management.html","digest":"sha256:abc123"}]}`))
	}))
	defer server.Close()

	asset, remoteHash, err := fetchLatestAsset(t.Context(), server.Client(), server.URL)
	if err != nil {
		t.Fatalf("fetchLatestAsset() error = %v", err)
	}
	if authorization != "" {
		t.Fatalf("Authorization = %q, want empty", authorization)
	}
	if asset == nil || asset.Name != managementAssetName {
		t.Fatalf("asset = %#v, want %q", asset, managementAssetName)
	}
	if remoteHash != "abc123" {
		t.Fatalf("remoteHash = %q, want %q", remoteHash, "abc123")
	}
}

func TestAutoUpdateSkipReason(t *testing.T) {
	tests := []struct {
		name       string
		cfg        *config.Config
		wantReason string
		wantSkip   bool
	}{
		{
			name:       "nil config",
			cfg:        nil,
			wantReason: "XinuGate uses embedded panel",
			wantSkip:   true,
		},
		{
			name: "cluster mode",
			cfg: &config.Config{
				Home: config.HomeConfig{Enabled: true},
			},
			wantReason: "XinuGate uses embedded panel",
			wantSkip:   true,
		},
		{
			name: "control panel disabled",
			cfg: &config.Config{
				RemoteManagement: config.RemoteManagement{DisableControlPanel: true},
			},
			wantReason: "XinuGate uses embedded panel",
			wantSkip:   true,
		},
		{
			name: "auto update disabled",
			cfg: &config.Config{
				RemoteManagement: config.RemoteManagement{DisableAutoUpdatePanel: true},
			},
			wantReason: "XinuGate uses embedded panel",
			wantSkip:   true,
		},
		{
			name:       "enabled",
			cfg:        &config.Config{},
			wantReason: "XinuGate uses embedded panel",
			wantSkip:   true,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			gotReason, gotSkip := autoUpdateSkipReason(tt.cfg)
			if gotReason != tt.wantReason || gotSkip != tt.wantSkip {
				t.Fatalf("autoUpdateSkipReason() = (%q, %t), want (%q, %t)", gotReason, gotSkip, tt.wantReason, tt.wantSkip)
			}
		})
	}
}

func TestResolveReleaseURL(t *testing.T) {
	tests := []struct {
		name string
		repo string
		want string
	}{
		{
			name: "empty uses upstream default",
			repo: "",
			want: defaultManagementReleaseURL,
		},
		{
			name: "github repo normalizes to api.github.com",
			repo: "https://github.com/xinu/XinuGate",
			want: "https://api.github.com/repos/xinu/XinuGate/releases/latest",
		},
		{
			name: "github repo with .git suffix",
			repo: "https://github.com/xinu/XinuGate.git",
			want: "https://api.github.com/repos/xinu/XinuGate/releases/latest",
		},
		{
			name: "github api url gains releases/latest",
			repo: "https://api.github.com/repos/xinu/XinuGate",
			want: "https://api.github.com/repos/xinu/XinuGate/releases/latest",
		},
		{
			name: "github api url with releases/latest stays",
			repo: "https://api.github.com/repos/xinu/XinuGate/releases/latest",
			want: "https://api.github.com/repos/xinu/XinuGate/releases/latest",
		},
		{
			name: "gitea repo normalizes to gitea api releases list",
			repo: "https://gitea.com/xinu/XinuGate",
			want: "https://gitea.com/api/v1/repos/xinu/XinuGate/releases",
		},
		{
			name: "gitea repo with .git suffix",
			repo: "https://gitea.com/xinu/XinuGate.git",
			want: "https://gitea.com/api/v1/repos/xinu/XinuGate/releases",
		},
		{
			name: "gitea api url stays",
			repo: "https://gitea.com/api/v1/repos/xinu/XinuGate/releases",
			want: "https://gitea.com/api/v1/repos/xinu/XinuGate/releases",
		},
		{
			name: "unknown host uses upstream default",
			repo: "https://example.com/xinu/XinuGate",
			want: defaultManagementReleaseURL,
		},
		{
			name: "garbage uses upstream default",
			repo: "://bad url",
			want: defaultManagementReleaseURL,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := resolveReleaseURL(tt.repo); got != tt.want {
				t.Fatalf("resolveReleaseURL(%q) = %q, want %q", tt.repo, got, tt.want)
			}
		})
	}
}

func TestFetchLatestAssetGiteaReleases(t *testing.T) {
	// A GitHub token is configured on purpose: it must never be sent to Gitea.
	t.Setenv("GITHUB_TOKEN", "asset-token")
	t.Setenv("GITSTORE_GIT_TOKEN", "")
	t.Setenv("GITSTORE_GIT_URL", "")

	var authorization string
	var accept string
	client := &http.Client{Transport: githubAssetTransport(func(req *http.Request) (*http.Response, error) {
		authorization = req.Header.Get("Authorization")
		accept = req.Header.Get("Accept")
		body := `[{"tag_name":"v0.3.0","name":"draft","draft":true,"assets":[]},{"tag_name":"v0.2.2","name":"XinuGate v0.2.2","draft":false,"assets":[{"name":"management.html","browser_download_url":"https://example.com/management.html"}]}]`
		return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body))}, nil
	})}

	asset, remoteHash, err := fetchLatestAsset(t.Context(), client, "https://gitea.com/api/v1/repos/xinu/XinuGate/releases")
	if err != nil {
		t.Fatalf("fetchLatestAsset() error = %v", err)
	}
	if authorization != "" {
		t.Fatalf("Authorization = %q, want empty (no token is sent to Gitea)", authorization)
	}
	if accept != "application/json" {
		t.Fatalf("Accept = %q, want application/json", accept)
	}
	if asset == nil || asset.Name != managementAssetName {
		t.Fatalf("asset = %#v, want %q", asset, managementAssetName)
	}
	if remoteHash != "" {
		t.Fatalf("remoteHash = %q, want empty (Gitea assets carry no digest)", remoteHash)
	}
}

func TestFetchLatestAssetGiteaNoUsableRelease(t *testing.T) {
	t.Setenv("GITHUB_TOKEN", "")
	t.Setenv("github_token", "")
	t.Setenv("GITSTORE_GIT_TOKEN", "")
	t.Setenv("GITSTORE_GIT_URL", "")

	draftOnly := &http.Client{Transport: githubAssetTransport(func(req *http.Request) (*http.Response, error) {
		body := `[{"tag_name":"v0.3.0","name":"draft","draft":true,"assets":[{"name":"management.html","browser_download_url":"https://example.com/management.html"}]}]`
		return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body))}, nil
	})}
	if _, _, err := fetchLatestAsset(t.Context(), draftOnly, "https://gitea.com/api/v1/repos/xinu/XinuGate/releases"); err == nil {
		t.Fatalf("fetchLatestAsset() error = nil, want error for draft-only releases")
	}

	noAsset := &http.Client{Transport: githubAssetTransport(func(req *http.Request) (*http.Response, error) {
		body := `[{"tag_name":"v0.2.2","name":"XinuGate v0.2.2","draft":false,"assets":[{"name":"other.txt","browser_download_url":"https://example.com/other.txt"}]}]`
		return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body))}, nil
	})}
	if _, _, err := fetchLatestAsset(t.Context(), noAsset, "https://gitea.com/api/v1/repos/xinu/XinuGate/releases"); err == nil {
		t.Fatalf("fetchLatestAsset() error = nil, want error when the release has no management asset")
	}
}
