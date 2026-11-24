package xinugate

import (
	"context"

	"xinugate/internal/configsource"
	"xinugate/internal/watcher"
	"xinugate/sdk/config"
	coreauth "xinugate/sdk/xinugate/auth"
)

func defaultWatcherFactory(configPath, authDir string, reload func(*config.Config)) (*WatcherWrapper, error) {
	return newWatcherWrapper(nil, configPath, authDir, reload)
}

// defaultWatcherFactoryWithSource creates a watcher that polls a non-file
// config source for changes instead of watching config.yaml on disk.
func defaultWatcherFactoryWithSource(source configsource.Source) WatcherFactory {
	return func(configPath, authDir string, reload func(*config.Config)) (*WatcherWrapper, error) {
		return newWatcherWrapper(source, configPath, authDir, reload)
	}
}

func newWatcherWrapper(source configsource.Source, configPath, authDir string, reload func(*config.Config)) (*WatcherWrapper, error) {
	w, err := watcher.NewWatcherWithSource(configPath, authDir, source, reload)
	if err != nil {
		return nil, err
	}

	return &WatcherWrapper{
		start: func(ctx context.Context) error {
			return w.Start(ctx)
		},
		stop: func() error {
			return w.Stop()
		},
		setConfig: func(cfg *config.Config) {
			w.SetConfig(cfg)
		},
		snapshotAuths: func() []*coreauth.Auth { return w.SnapshotCoreAuths() },
		snapshotAuthFile: func(path string) ([]*coreauth.Auth, error) {
			return w.SnapshotAuthFile(path)
		},
		setUpdateQueue: func(queue chan<- watcher.AuthUpdate) {
			w.SetAuthUpdateQueue(queue)
		},
		dispatchRuntimeUpdate: func(update watcher.AuthUpdate) bool {
			return w.DispatchRuntimeAuthUpdate(update)
		},
		dispatchPersistedAuth: func(update watcher.AuthUpdate) bool {
			return w.DispatchPersistedAuthUpdate(update)
		},
		dispatchPersistedAuthWithRev: func(update *watcher.AuthUpdate) (bool, uint64) {
			return w.DispatchPersistedAuthUpdateWithRevision(update)
		},
		rereadDiscardedFileSnapshot: func(auth *coreauth.Auth) {
			w.RereadDiscardedFileSnapshot(auth)
		},
		setPluginAuthParser: func(parser PluginAuthParser) {
			w.SetPluginAuthParser(parser)
		},
		reloadConfigIfChanged: func() {
			w.ReloadConfigIfChanged()
		},
	}, nil
}
