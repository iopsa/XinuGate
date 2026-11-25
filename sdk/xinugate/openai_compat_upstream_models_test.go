package xinugate

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"xinugate/internal/registry"
	"xinugate/sdk/config"
	coreauth "xinugate/sdk/xinugate/auth"
)

func openAICompatResetTestCache() {
	openAICompatUpstreamMu.Lock()
	openAICompatUpstreamCache = make(map[string]openAICompatUpstreamCacheEntry)
	openAICompatUpstreamMu.Unlock()
}

func TestOpenAICompatCandidateKeys(t *testing.T) {
	got := openAICompatCandidateKeys("nous/tencent/hy4-flash:free")
	want := []string{
		"nous/tencent/hy4-flash:free",
		"nous/tencent/hy4-flash",
		"tencent/hy4-flash:free",
		"tencent/hy4-flash",
		"hy4-flash:free",
		"hy4-flash",
	}
	if len(got) != len(want) {
		t.Fatalf("candidate keys = %#v, want %#v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("candidate keys = %#v, want %#v", got, want)
		}
	}
}

func TestStripOpenAICompatVariantSuffix(t *testing.T) {
	tests := map[string]string{
		"tencent/hy4-flash:free":       "tencent/hy4-flash",
		"google/gemini-4-carbon:batch": "google/gemini-4-carbon",
		"openai/gpt-5":                 "openai/gpt-5",
		"plain":                        "plain",
	}
	for input, want := range tests {
		if got := stripOpenAICompatVariantSuffix(input); got != want {
			t.Errorf("stripOpenAICompatVariantSuffix(%q) = %q, want %q", input, got, want)
		}
	}
}

func TestParseOpenAICompatUpstreamCatalog(t *testing.T) {
	body := []byte(`{"data":[
		{"id":"tencent/hy4-flash","context_length":1048576,"top_provider":{"context_length":1048576,"max_completion_tokens":65536}},
		{"id":"google/gemini-4-carbon:batch","top_provider":{"context_length":524288,"max_completion_tokens":943718}},
		{"id":"no-limits"}
	]}`)
	catalog, ok := parseOpenAICompatUpstreamCatalog(body)
	if !ok {
		t.Fatal("parseOpenAICompatUpstreamCatalog ok = false, want true")
	}
	if _, exists := catalog.lookup("missing/model"); exists {
		t.Fatal("catalog should not match a missing id")
	}
	hy4, ok := catalog.lookup("nous/tencent/hy4-flash:free")
	if !ok {
		t.Fatal("expected prefixed/suffixed lookup to resolve")
	}
	if hy4.ContextLength != 1048576 {
		t.Errorf("context length = %d, want 1048576", hy4.ContextLength)
	}
	if hy4.MaxCompletionTokens != 65536 {
		t.Errorf("max completion tokens = %d, want 65536", hy4.MaxCompletionTokens)
	}
	carbon, ok := catalog.lookup("google/gemini-4-carbon")
	if !ok {
		t.Fatal("expected base id lookup to resolve")
	}
	if carbon.ContextLength != 524288 {
		t.Errorf("context length = %d, want 524288", carbon.ContextLength)
	}
	if carbon.MaxCompletionTokens != 943718 {
		t.Errorf("max completion tokens = %d, want 943718", carbon.MaxCompletionTokens)
	}
}

func newOpenAICompatUpstreamTestService(t *testing.T, baseURL string, models ...config.OpenAICompatibilityModel) (*Service, *config.Config) {
	t.Helper()
	cfg := &config.Config{
		OpenAICompatibility: []config.OpenAICompatibility{{
			Name:          "Nous",
			Prefix:        "nous",
			BaseURL:       baseURL,
			APIKeyEntries: []config.OpenAICompatibilityAPIKey{{APIKey: "test-key"}},
			Models:        models,
		}},
	}
	return &Service{cfg: cfg}, cfg
}

func newOpenAICompatUpstreamTestAuth(id, baseURL string) *coreauth.Auth {
	return &coreauth.Auth{
		ID:       id,
		Provider: "openai-compatible-nous",
		Label:    "Nous",
		Prefix:   "nous",
		Status:   coreauth.StatusActive,
		Attributes: map[string]string{
			"auth_kind":    "apikey",
			"api_key":      "test-key",
			"base_url":     baseURL,
			"compat_name":  "Nous",
			"provider_key": "openai-compatible-nous",
			"config_index": "0",
		},
	}
}

func TestAsyncProbeOpenAICompatUpstreamModelsMergesContextLength(t *testing.T) {
	var mu sync.Mutex
	seenAuth := ""
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/models" {
			http.NotFound(w, r)
			return
		}
		mu.Lock()
		seenAuth = r.Header.Get("Authorization")
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"data":[{"id":"tencent/hy4-flash","context_length":1048576,"top_provider":{"context_length":1048576,"max_completion_tokens":65536}}]}`)
	}))
	defer server.Close()

	service, _ := newOpenAICompatUpstreamTestService(t, server.URL,
		config.OpenAICompatibilityModel{Name: "tencent/hy4-flash:free", Alias: "tencent/hy4-flash:free"},
	)
	auth := newOpenAICompatUpstreamTestAuth("auth-compat-merge", server.URL)

	reg := GlobalModelRegistry()
	reg.UnregisterClient(auth.ID)
	t.Cleanup(func() {
		reg.UnregisterClient(auth.ID)
		openAICompatResetTestCache()
	})

	service.registerModelsForAuth(context.Background(), auth)
	service.WaitOpenAICompatProbes()

	mu.Lock()
	authHeader := seenAuth
	mu.Unlock()
	if authHeader != "Bearer test-key" {
		t.Fatalf("Authorization header = %q, want %q", authHeader, "Bearer test-key")
	}

	var merged *ModelInfo
	for _, model := range reg.GetModelsForClient(auth.ID) {
		if model == nil {
			continue
		}
		if strings.EqualFold(strings.TrimSpace(model.ID), "nous/tencent/hy4-flash:free") {
			merged = model
			break
		}
	}
	if merged == nil {
		t.Fatal("expected prefixed model to be registered")
	}
	if merged.ContextLength != 1048576 {
		t.Errorf("context length = %d, want 1048576", merged.ContextLength)
	}
	if merged.MaxContextLength != 1048576 {
		t.Errorf("max context length = %d, want 1048576", merged.MaxContextLength)
	}
	if merged.MaxCompletionTokens != 65536 {
		t.Errorf("max completion tokens = %d, want 65536", merged.MaxCompletionTokens)
	}
	if merged.OutputTokenLimit != 65536 {
		t.Errorf("output token limit = %d, want 65536", merged.OutputTokenLimit)
	}

	// Model-list responses read the merged registration view, not the client copy.
	mergedView := registry.GetGlobalRegistry().GetModelInfo("nous/tencent/hy4-flash:free", "")
	if mergedView == nil {
		t.Fatal("expected merged model registration to exist")
	}
	if mergedView.ContextLength != 1048576 {
		t.Errorf("merged view context length = %d, want 1048576", mergedView.ContextLength)
	}
	if mergedView.MaxCompletionTokens != 65536 {
		t.Errorf("merged view max completion tokens = %d, want 65536", mergedView.MaxCompletionTokens)
	}
}

func TestAsyncProbeOpenAICompatUpstreamModelsKeepsManualContextOverride(t *testing.T) {
	const manual = 131072
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"data":[{"id":"tencent/hy4-flash","context_length":1048576,"top_provider":{"max_completion_tokens":65536}}]}`)
	}))
	defer server.Close()

	service, _ := newOpenAICompatUpstreamTestService(t, server.URL,
		config.OpenAICompatibilityModel{Name: "tencent/hy4-flash:free", Alias: "tencent/hy4-flash:free", MaxContextLength: manual},
	)
	auth := newOpenAICompatUpstreamTestAuth("auth-compat-manual", server.URL)

	testRegistry := GlobalModelRegistry()
	testRegistry.UnregisterClient(auth.ID)
	t.Cleanup(func() {
		testRegistry.UnregisterClient(auth.ID)
		openAICompatResetTestCache()
	})

	service.registerModelsForAuth(context.Background(), auth)
	service.WaitOpenAICompatProbes()

	for _, model := range testRegistry.GetModelsForClient(auth.ID) {
		if model == nil || !strings.EqualFold(strings.TrimSpace(model.ID), "nous/tencent/hy4-flash:free") {
			continue
		}
		if model.ContextLength != manual {
			t.Errorf("context length = %d, want manual override %d", model.ContextLength, manual)
		}
		if model.MaxCompletionTokens != 65536 {
			t.Errorf("max completion tokens = %d, want 65536 (still filled from upstream)", model.MaxCompletionTokens)
		}
		return
	}
	t.Fatal("expected prefixed model to be registered")
}

func TestFetchOpenAICompatUpstreamCatalogCachesResults(t *testing.T) {
	var mu sync.Mutex
	requests := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		requests++
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"data":[{"id":"tencent/hy4-flash","context_length":1048576}]}`)
	}))
	defer server.Close()

	service, _ := newOpenAICompatUpstreamTestService(t, server.URL,
		config.OpenAICompatibilityModel{Name: "tencent/hy4-flash:free", Alias: "tencent/hy4-flash:free"},
	)
	auth := newOpenAICompatUpstreamTestAuth("auth-compat-cache", server.URL)

	openAICompatResetTestCache()
	t.Cleanup(openAICompatResetTestCache)

	if _, ok := service.fetchOpenAICompatUpstreamCatalog(context.Background(), auth).lookup("tencent/hy4-flash"); !ok {
		t.Fatal("expected catalog to resolve model on first fetch")
	}
	if _, ok := service.fetchOpenAICompatUpstreamCatalog(context.Background(), auth).lookup("tencent/hy4-flash"); !ok {
		t.Fatal("expected catalog to resolve model on cached fetch")
	}

	mu.Lock()
	defer mu.Unlock()
	if requests != 1 {
		t.Fatalf("upstream requests = %d, want 1 (second fetch should hit the cache)", requests)
	}
}

func TestFetchOpenAICompatUpstreamCatalogFallsBackToAPIKeyHeader(t *testing.T) {
	var mu sync.Mutex
	seen := ""
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" {
			http.Error(w, "bearer not supported", http.StatusUnauthorized)
			return
		}
		mu.Lock()
		seen = r.Header.Get("x-api-key")
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"data":[{"id":"tencent/hy4-flash","context_length":1048576}]}`)
	}))
	defer server.Close()

	service, _ := newOpenAICompatUpstreamTestService(t, server.URL,
		config.OpenAICompatibilityModel{Name: "tencent/hy4-flash:free", Alias: "tencent/hy4-flash:free"},
	)
	auth := newOpenAICompatUpstreamTestAuth("auth-compat-xapikey", server.URL)

	openAICompatResetTestCache()
	t.Cleanup(openAICompatResetTestCache)

	catalog := service.fetchOpenAICompatUpstreamCatalog(context.Background(), auth)
	if _, ok := catalog.lookup("tencent/hy4-flash"); !ok {
		t.Fatal("expected x-api-key fallback to resolve catalog")
	}
	mu.Lock()
	defer mu.Unlock()
	if seen != "test-key" {
		t.Fatalf("x-api-key header = %q, want %q", seen, "test-key")
	}
}
