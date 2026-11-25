package xinugate

import (
	"context"
	"crypto/sha256"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/MoeForge/moego/json"
	log "github.com/sirupsen/logrus"
	"xinugate/internal/util"
	"xinugate/sdk/config"
	"xinugate/sdk/proxyutil"
	coreauth "xinugate/sdk/xinugate/auth"
)

const (
	// openAICompatUpstreamProbeTimeout bounds a single upstream /models fetch.
	openAICompatUpstreamProbeTimeout = 8 * time.Second
	// openAICompatUpstreamCacheTTL is how long a successful catalog is reused.
	openAICompatUpstreamCacheTTL = 1 * time.Hour
	// openAICompatUpstreamFailureTTL is how long a failed fetch is remembered.
	openAICompatUpstreamFailureTTL = 5 * time.Minute
	// openAICompatUpstreamMaxBodyBytes caps the accepted catalog response size.
	openAICompatUpstreamMaxBodyBytes = 8 << 20
	// openAICompatUpstreamUserAgent matches the User-Agent used for OpenAI-compat
	// inference requests; some upstreams (e.g. Nous) reject Go's default UA.
	openAICompatUpstreamUserAgent = "xinugate-openai-compat"
)

// openAICompatUpstreamModel carries the upstream metadata worth merging into the
// locally registered model catalog.
type openAICompatUpstreamModel struct {
	ContextLength       int
	MaxCompletionTokens int
}

// openAICompatUpstreamCatalog is a read-only lookup table keyed by normalized
// upstream model ids.
type openAICompatUpstreamCatalog struct {
	models map[string]openAICompatUpstreamModel
}

func (c openAICompatUpstreamCatalog) lookup(modelID string) (openAICompatUpstreamModel, bool) {
	if len(c.models) == 0 {
		return openAICompatUpstreamModel{}, false
	}
	for _, key := range openAICompatCandidateKeys(modelID) {
		if model, ok := c.models[key]; ok {
			return model, true
		}
	}
	return openAICompatUpstreamModel{}, false
}

type openAICompatUpstreamCacheEntry struct {
	catalog   openAICompatUpstreamCatalog
	expiresAt time.Time
}

var (
	openAICompatUpstreamNowFunc = time.Now
	openAICompatUpstreamMu      sync.RWMutex
	openAICompatUpstreamCache   = make(map[string]openAICompatUpstreamCacheEntry)
)

func purgeExpiredOpenAICompatUpstreamCacheLocked(now time.Time) {
	for key, entry := range openAICompatUpstreamCache {
		if !now.Before(entry.expiresAt) {
			delete(openAICompatUpstreamCache, key)
		}
	}
}

// openAICompatCandidateKeys returns the normalized ids a registered model may be
// known by upstream, longest (most specific) first. Registered ids carry the
// configured provider prefix (e.g. "nous/tencent/hy4-flash:free") and often a
// variant suffix (":free") that upstream catalogs omit.
func openAICompatCandidateKeys(modelID string) []string {
	modelID = strings.ToLower(strings.TrimSpace(modelID))
	if modelID == "" {
		return nil
	}
	segments := strings.Split(modelID, "/")
	keys := make([]string, 0, len(segments)*2)
	seen := make(map[string]struct{}, len(segments)*2)
	add := func(key string) {
		key = strings.TrimSpace(key)
		if key == "" {
			return
		}
		if _, exists := seen[key]; exists {
			return
		}
		seen[key] = struct{}{}
		keys = append(keys, key)
	}
	for i := 0; i < len(segments); i++ {
		candidate := strings.Join(segments[i:], "/")
		add(candidate)
		add(stripOpenAICompatVariantSuffix(candidate))
	}
	return keys
}

// stripOpenAICompatVariantSuffix removes a trailing upstream variant marker such
// as ":free" or ":batch" so a configured alias can match its base catalog entry.
func stripOpenAICompatVariantSuffix(modelID string) string {
	idx := strings.LastIndex(modelID, ":")
	if idx <= 0 || idx+1 >= len(modelID) {
		return modelID
	}
	switch modelID[idx+1:] {
	case "free", "batch", "online", "search", "preview", "nitro":
		return modelID[:idx]
	default:
		return modelID
	}
}

// isOpenAICompatProviderKey reports whether providerKey belongs to a configured
// OpenAI-compatibility provider entry.
func (s *Service) isOpenAICompatProviderKey(providerKey string) bool {
	if s == nil {
		return false
	}
	providerKey = strings.ToLower(strings.TrimSpace(providerKey))
	if providerKey == "" {
		return false
	}
	s.cfgMu.RLock()
	cfg := s.cfg
	s.cfgMu.RUnlock()
	if cfg == nil {
		return false
	}
	for i := range cfg.OpenAICompatibility {
		compat := &cfg.OpenAICompatibility[i]
		if compat == nil || compat.Disabled {
			continue
		}
		name := strings.ToLower(strings.TrimSpace(compat.Name))
		if name == "" {
			continue
		}
		if providerKey == name || providerKey == util.OpenAICompatibleProviderKey(name) {
			return true
		}
	}
	return false
}

// asyncProbeOpenAICompatUpstreamModels fetches the provider's own /models catalog
// in the background and merges context/token limits into the already-registered
// models. It never blocks registration and never overrides explicit config.
func (s *Service) asyncProbeOpenAICompatUpstreamModels(ctx context.Context, auth *coreauth.Auth, providerKey string) {
	if s == nil || auth == nil || strings.TrimSpace(auth.ID) == "" || auth.Disabled {
		return
	}
	if !s.isOpenAICompatProviderKey(providerKey) {
		return
	}
	authClone := auth.Clone()
	if authClone == nil {
		return
	}
	probeCtx := ctx
	if probeCtx == nil {
		probeCtx = context.Background()
	}
	if probeCtx.Err() != nil {
		return
	}

	s.openAICompatProbeWg.Add(1)
	go func() {
		defer s.openAICompatProbeWg.Done()
		catalog := s.fetchOpenAICompatUpstreamCatalog(probeCtx, authClone)
		if len(catalog.models) == 0 {
			return
		}
		if s.coreManager != nil {
			current, exists := s.coreManager.GetByID(authClone.ID)
			if !exists || current == nil || current.Disabled {
				log.Debugf("openai-compat upstream probe skipped for %s: auth no longer active", authClone.ID)
				return
			}
			if current.RegistrationEpoch != authClone.RegistrationEpoch {
				log.Debugf("openai-compat upstream probe skipped for %s: auth epoch changed", authClone.ID)
				return
			}
		}
		applied := false
		for attempt := 0; attempt < 2; attempt++ {
			// Re-read the epoch: the auth may have been re-registered between the
			// fetch and the apply, which would leave the merged views stale.
			currentEpoch := GlobalModelRegistry().ClientRegistrationEpoch(authClone.ID)
			if currentEpoch == 0 {
				break
			}
			applied = GlobalModelRegistry().ApplyClientModelMetadata(authClone.ID, currentEpoch, func(modelID string, info *ModelInfo) {
				upstream, ok := catalog.lookup(modelID)
				if !ok {
					return
				}
				openAICompatApplyUpstreamModelInfo(info, upstream)
			})
			if applied {
				break
			}
		}
		if !applied || s.coreManager == nil {
			log.Debugf("openai-compat upstream probe not applied for %s (catalog entries: %d)", authClone.ID, len(catalog.models))
			return
		}
		s.coreManager.ReconcileRegistryModelStates(context.Background(), authClone.ID)
		s.coreManager.RefreshSchedulerEntry(authClone.ID)
	}()
}

// WaitOpenAICompatProbes waits for in-flight upstream catalog probes.
func (s *Service) WaitOpenAICompatProbes() {
	if s == nil {
		return
	}
	s.openAICompatProbeWg.Wait()
}

func openAICompatApplyUpstreamModelInfo(info *ModelInfo, upstream openAICompatUpstreamModel) {
	if info == nil {
		return
	}
	if info.ContextLength <= 0 && upstream.ContextLength > 0 {
		info.ContextLength = upstream.ContextLength
	}
	if info.MaxContextLength <= 0 && upstream.ContextLength > 0 {
		info.MaxContextLength = upstream.ContextLength
	}
	if info.MaxCompletionTokens <= 0 && upstream.MaxCompletionTokens > 0 {
		info.MaxCompletionTokens = upstream.MaxCompletionTokens
	}
	if info.OutputTokenLimit <= 0 && upstream.MaxCompletionTokens > 0 {
		info.OutputTokenLimit = upstream.MaxCompletionTokens
	}
}

// openAICompatUpstreamEndpoint resolves the base URL, API key, proxy, and headers
// used to query a provider's own model catalog.
func (s *Service) openAICompatUpstreamEndpoint(auth *coreauth.Auth) (baseURL, apiKey, proxyURL string, headers map[string]string) {
	if auth == nil {
		return "", "", "", nil
	}
	if auth.Attributes != nil {
		baseURL = strings.TrimSpace(auth.Attributes["base_url"])
		apiKey = strings.TrimSpace(auth.Attributes[coreauth.AttributeAPIKey])
	}
	proxyURL = strings.TrimSpace(auth.ProxyURL)

	s.cfgMu.RLock()
	cfg := s.cfg
	s.cfgMu.RUnlock()
	if cfg == nil {
		return baseURL, apiKey, proxyURL, headers
	}
	var entry *config.OpenAICompatibility
	if indexed := configEntryForAuthIndex(auth, cfg.OpenAICompatibility); indexed != nil {
		entry = indexed
	}
	if entry == nil {
		compatName := ""
		providerKey := ""
		if auth.Attributes != nil {
			compatName = strings.TrimSpace(auth.Attributes["compat_name"])
			providerKey = strings.TrimSpace(auth.Attributes["provider_key"])
		}
		for i := range cfg.OpenAICompatibility {
			candidate := &cfg.OpenAICompatibility[i]
			if candidate == nil || candidate.Disabled {
				continue
			}
			name := strings.ToLower(strings.TrimSpace(candidate.Name))
			if name == "" {
				continue
			}
			if strings.EqualFold(name, compatName) ||
				strings.EqualFold(name, providerKey) ||
				strings.EqualFold(util.OpenAICompatibleProviderKey(name), providerKey) {
				entry = candidate
				break
			}
		}
	}
	if entry == nil {
		return baseURL, apiKey, proxyURL, headers
	}
	if baseURL == "" {
		baseURL = strings.TrimSpace(entry.BaseURL)
	}
	if apiKey == "" {
		for i := range entry.APIKeyEntries {
			if key := strings.TrimSpace(entry.APIKeyEntries[i].APIKey); key != "" {
				apiKey = key
				break
			}
		}
	}
	if len(headers) == 0 {
		headers = entry.Headers
	}
	return baseURL, apiKey, proxyURL, headers
}

func (s *Service) fetchOpenAICompatUpstreamCatalog(ctx context.Context, auth *coreauth.Auth) openAICompatUpstreamCatalog {
	empty := openAICompatUpstreamCatalog{}
	baseURL, apiKey, proxyURL, headers := s.openAICompatUpstreamEndpoint(auth)
	if baseURL == "" || apiKey == "" {
		return empty
	}
	cacheKey := openAICompatUpstreamCacheKey(baseURL, apiKey, proxyURL)
	now := openAICompatUpstreamNowFunc()
	openAICompatUpstreamMu.RLock()
	entry, ok := openAICompatUpstreamCache[cacheKey]
	openAICompatUpstreamMu.RUnlock()
	if ok && now.Before(entry.expiresAt) {
		return entry.catalog
	}

	catalog, ok := s.fetchOpenAICompatUpstreamCatalogFromURL(ctx, baseURL, apiKey, proxyURL, headers)
	ttl := openAICompatUpstreamCacheTTL
	if !ok {
		ttl = openAICompatUpstreamFailureTTL
		catalog = empty
	}
	nowInside := openAICompatUpstreamNowFunc()
	openAICompatUpstreamMu.Lock()
	purgeExpiredOpenAICompatUpstreamCacheLocked(nowInside)
	openAICompatUpstreamCache[cacheKey] = openAICompatUpstreamCacheEntry{
		catalog:   catalog,
		expiresAt: nowInside.Add(ttl),
	}
	openAICompatUpstreamMu.Unlock()
	if !ok {
		return empty
	}
	return catalog
}

func openAICompatUpstreamCacheKey(baseURL, apiKey, proxyURL string) string {
	sum := sha256.Sum256([]byte(strings.ToLower(strings.TrimSpace(baseURL)) + "\x00" + apiKey + "\x00" + strings.TrimSpace(proxyURL)))
	return fmt.Sprintf("%x", sum)
}

type openAICompatUpstreamModelsResponse struct {
	Data []openAICompatUpstreamModelEntry `json:"data"`
}

type openAICompatUpstreamModelEntry struct {
	ID            string `json:"id"`
	ContextLength *int64 `json:"context_length"`
	TopProvider   *struct {
		ContextLength       *int64 `json:"context_length"`
		MaxCompletionTokens *int64 `json:"max_completion_tokens"`
	} `json:"top_provider"`
}

func (s *Service) fetchOpenAICompatUpstreamCatalogFromURL(ctx context.Context, baseURL, apiKey, proxyURL string, headers map[string]string) (openAICompatUpstreamCatalog, bool) {
	baseCtx := ctx
	if baseCtx == nil {
		baseCtx = context.Background()
	}
	// One-shot discovery fetch; bound it so a stalled upstream cannot pin Shutdown.
	probeCtx, cancel := context.WithTimeout(baseCtx, openAICompatUpstreamProbeTimeout)
	defer cancel()

	client := &http.Client{Timeout: openAICompatUpstreamProbeTimeout}
	if transport, _, errProxy := proxyutil.BuildHTTPTransport(proxyURL); errProxy == nil && transport != nil {
		client.Transport = transport
	}

	requestURL := strings.TrimRight(strings.TrimSpace(baseURL), "/") + "/models"
	fetchWithAuth := func(authHeader, authValue string) (openAICompatUpstreamCatalog, int, bool) {
		req, errReq := http.NewRequestWithContext(probeCtx, http.MethodGet, requestURL, nil)
		if errReq != nil {
			return openAICompatUpstreamCatalog{}, 0, false
		}
		req.Close = true
		req.Header.Set("Accept", "application/json")
		req.Header.Set("User-Agent", openAICompatUpstreamUserAgent)
		if authValue != "" {
			req.Header.Set(authHeader, authValue)
		}
		for key, value := range headers {
			if strings.TrimSpace(key) == "" {
				continue
			}
			req.Header.Set(key, value)
		}

		resp, errDo := client.Do(req)
		if errDo != nil {
			log.Debugf("openai-compat upstream catalog fetch failed for %s: %v", baseURL, errDo)
			return openAICompatUpstreamCatalog{}, 0, false
		}
		defer func() {
			if errClose := resp.Body.Close(); errClose != nil {
				log.Debugf("openai-compat upstream catalog fetch: close response body: %v", errClose)
			}
		}()
		if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
			log.Debugf("openai-compat upstream catalog fetch for %s returned status %d", baseURL, resp.StatusCode)
			return openAICompatUpstreamCatalog{}, resp.StatusCode, false
		}
		body, errRead := io.ReadAll(io.LimitReader(resp.Body, openAICompatUpstreamMaxBodyBytes))
		if errRead != nil {
			return openAICompatUpstreamCatalog{}, resp.StatusCode, false
		}
		catalog, ok := parseOpenAICompatUpstreamCatalog(body)
		if !ok {
			return openAICompatUpstreamCatalog{}, resp.StatusCode, false
		}
		return catalog, resp.StatusCode, true
	}

	catalog, status, ok := fetchWithAuth("Authorization", "Bearer "+apiKey)
	if ok {
		return catalog, true
	}
	// Some OpenAI-compatible upstreams authenticate with x-api-key instead of
	// Authorization: Bearer. Retry once on auth rejection before giving up.
	if status != http.StatusUnauthorized && status != http.StatusForbidden {
		return openAICompatUpstreamCatalog{}, false
	}
	catalog, _, ok = fetchWithAuth("x-api-key", apiKey)
	return catalog, ok
}

func parseOpenAICompatUpstreamCatalog(body []byte) (openAICompatUpstreamCatalog, bool) {
	var decoded openAICompatUpstreamModelsResponse
	if errUnmarshal := json.Unmarshal(body, &decoded); errUnmarshal != nil {
		return openAICompatUpstreamCatalog{}, false
	}
	if len(decoded.Data) == 0 {
		return openAICompatUpstreamCatalog{}, false
	}
	catalog := openAICompatUpstreamCatalog{models: make(map[string]openAICompatUpstreamModel, len(decoded.Data))}
	for _, entry := range decoded.Data {
		id := strings.ToLower(strings.TrimSpace(entry.ID))
		if id == "" {
			continue
		}
		model := openAICompatUpstreamModel{}
		if entry.ContextLength != nil && *entry.ContextLength > 0 {
			model.ContextLength = int(*entry.ContextLength)
		}
		if entry.TopProvider != nil {
			if entry.TopProvider.ContextLength != nil && *entry.TopProvider.ContextLength > 0 {
				if model.ContextLength == 0 || int(*entry.TopProvider.ContextLength) > model.ContextLength {
					model.ContextLength = int(*entry.TopProvider.ContextLength)
				}
			}
			if entry.TopProvider.MaxCompletionTokens != nil && *entry.TopProvider.MaxCompletionTokens > 0 {
				model.MaxCompletionTokens = int(*entry.TopProvider.MaxCompletionTokens)
			}
		}
		for _, key := range []string{id, stripOpenAICompatVariantSuffix(id)} {
			if key == "" {
				continue
			}
			if existing, exists := catalog.models[key]; exists {
				merged := existing
				if merged.ContextLength == 0 || (model.ContextLength > 0 && model.ContextLength > merged.ContextLength) {
					merged.ContextLength = model.ContextLength
				}
				if merged.MaxCompletionTokens == 0 {
					merged.MaxCompletionTokens = model.MaxCompletionTokens
				}
				catalog.models[key] = merged
				continue
			}
			catalog.models[key] = model
		}
	}
	if len(catalog.models) == 0 {
		return openAICompatUpstreamCatalog{}, false
	}
	return catalog, true
}
