// Restart-required visual config fields (P0-1 audit, 2026-11-28).
//
// How a config save reaches the running gateway:
//  1. The management API persists the document to SQLite and updates the
//     handler's own config (h.cfg) immediately, so management middleware
//     (allow-remote, secret key) reacts at once.
//  2. The config watcher polls the SQLite source revision every 1s
//     (internal/watcher/config_poll.go: configPollInterval) and reloads via
//     Service.applyWatcherConfigUpdate -> applyConfigRuntime ->
//     Server.UpdateClientsContext (internal/gateway/server_reload.go).
//     Everything applied there takes effect WITHOUT a restart.
//  3. Nothing re-creates the HTTP listener or re-runs NewServer wiring.
//
// RESTART-REQUIRED (read once at startup, never re-applied):
//  - host (server.host): the listener address is built once in
//    NewServer (internal/gateway/server.go: s.server = &http.Server{Addr:
//    fmt.Sprintf("%s:%d", cfg.Host, cfg.Port)}) and Start() listens once.
//  - port (server.port): same listener address as host.
//  - tlsEnable (server.tls.enable): the TLS listener is wrapped once in
//    Start() (server.go: tls.NewListener). Turning TLS on/off needs a new
//    listener. NOTE: tls.cert / tls.key are LIVE — GetCertificate reads
//    s.getConfig() on every handshake, so cert/key rotation applies
//    without a restart (server.go GetCertificate comment).
//  - commercialMode (server.commercial-mode): the request-logging
//    middleware is attached only when !CommercialMode in NewServer
//    (server.go: `if !cfg.CommercialMode { ... engine.Use(...) }`).
//    The post-save notification already warns about this one.
//
// LIVE (no restart), proven from the reload path:
//  - trusted-proxies: clientip.SetTrustedProxies(cfg.TrustedProxies) in
//    UpdateClientsContext. (The old UI hint claiming a restart is
//    required was wrong and is fixed with this change.)
//  - debug / logging-to-file / logs-max-total-size / error-logs-max-files /
//    request-log: util.SetLogLevel + logging.ConfigureLogOutput +
//    request-logger setters in UpdateClientsContext.
//  - usage-statistics-enabled / redis-usage-queue-retention-seconds:
//    redisqueue + usagehistory setters in UpdateClientsContext.
//  - disable-cooling / transient-error-cooldown-seconds: auth package
//    setters in UpdateClientsContext.
//  - routing strategy / session-affinity / TTL / subagents / rebind-on:
//    routing selector rebuilt in Service.applyManagerConfig.
//  - request-retry / max-retry-credentials / max-retry-interval:
//    AuthManager.SetRetryConfig in UpdateClientsContext.
//  - ws-auth: s.wsAuthEnabled.Store in UpdateClientsContext.
//  - github-token: githubauth.SetToken in UpdateClientsContext.
//  - public-models-endpoint: allowPublicModels closure reads
//    s.getConfig() per request (server_routes.go).
//  - allow-remote / secret-key: read from h.cfg per request in the
//    management middleware (handler.go Middleware/AuthenticateManagementKey).
//  - disable-control-panel: tryServeManagementControlPanel reads
//    s.getConfig() per request; s.cfg is replaced by UpdateClientsContext.
//  - discovery (enabled / service-type / subtypes / ...):
//    Service.applyDiscoveryConfigContext runs on every config update.
//  - plugins enabled / store-sources / store-auth: pluginHost.ApplyConfig
//    runs on every management reload; store sources are read per request.
//  - auth-dir: token store SetBaseDir in UpdateClientsContext, and the
//    watcher re-points its watched auth dir on reload.
//  - api-keys: applyAccessConfig in UpdateClientsContext.
//  - proxy-url, passthrough-headers, force-model-prefix, payload rules,
//    streaming, oauth provider header defaults, antigravity signature
//    cache, claude tool-search, quota switches: all flow through the
//    rebuilt SDK config (handlers.UpdateClients(effectiveSDKConfig(cfg))).
//  - server-id (server.server-id): no consumer found anywhere in this
//    repo; changing it has no observable runtime effect, so it is not
//    restart-required either.
//
// This set intentionally lists VISUAL field keys (VisualConfigValues keys),
// not YAML paths, because the UI decides per rendered field.
export const RESTART_REQUIRED_FIELDS: ReadonlySet<string> = new Set([
  'host',
  'port',
  'tlsEnable',
  'commercialMode',
]);

export function isRestartRequiredField(field: string): boolean {
  return RESTART_REQUIRED_FIELDS.has(field);
}

export function restartRequiredChangedFields(
  dirtyFields: ReadonlySet<string>
): string[] {
  return [...dirtyFields].filter((field) => RESTART_REQUIRED_FIELDS.has(field));
}

export function hasRestartRequiredChange(dirtyFields: ReadonlySet<string>): boolean {
  return restartRequiredChangedFields(dirtyFields).length > 0;
}
