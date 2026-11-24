package watcher

import (
	"context"
	"time"

	log "github.com/sirupsen/logrus"
	"xinugate/internal/configsource"
)

// configPollInterval controls how quickly edits made directly in SQLite are
// picked up. Management API writes also call the reload path directly, so this
// poll is mainly for external database tools.
const configPollInterval = 1 * time.Second

// pollConfigSource watches a non-file config source for revision changes.
func (w *Watcher) pollConfigSource(ctx context.Context, src configsource.Source) {
	ticker := time.NewTicker(configPollInterval)
	defer ticker.Stop()

	// The config was already loaded before the watcher started. Seed both the
	// revision and content fingerprint from that state so an edit in the startup
	// window is not mistaken for the baseline.
	last, errRevision := src.Revision()
	if errRevision != nil {
		log.WithError(errRevision).Warn("failed to read initial config source revision")
	}
	if fingerprint, errFingerprint := w.configFingerprint(src); errFingerprint != nil {
		log.WithError(errFingerprint).Warn("failed to fingerprint initial config source")
	} else {
		w.clientsMutex.Lock()
		w.lastConfigHash = fingerprint
		w.clientsMutex.Unlock()
	}

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if w.stopped.Load() {
				return
			}
			revision, err := src.Revision()
			if err != nil {
				log.WithError(err).Debug("failed to read config source revision")
				continue
			}
			if revision == last {
				continue
			}
			// Only advance the baseline after a successful reload, so a bad edit
			// is retried instead of leaving the runtime config stale forever.
			if w.ReloadConfigIfChanged() {
				last = revision
			}
		}
	}
}
