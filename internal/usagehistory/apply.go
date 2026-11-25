package usagehistory

import (
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	log "github.com/sirupsen/logrus"
)

const autoFlushInterval = 30 * time.Second

var applyState = struct {
	sync.Mutex
	baseDir    string
	activePath string
	stop       chan struct{}
	done       <-chan struct{}
}{}

// ApplyConfig reconciles the process-wide usage-history store with the live
// configuration. It is safe to call on every config reload: an unchanged
// enabled store is kept, while disabling or moving the store drains the old
// auto-flush loop before its database is closed.
//
// An empty dir keeps the directory from the first call. When no directory was
// ever supplied, the current working directory is used, matching the original
// boot-time behavior.
func ApplyConfig(enabled bool, dir string) {
	applyState.Lock()
	defer applyState.Unlock()

	if trimmed := strings.TrimSpace(dir); trimmed != "" {
		applyState.baseDir = trimmed
	}
	baseDir := applyState.baseDir
	if baseDir == "" {
		if wd, errWD := os.Getwd(); errWD == nil {
			baseDir = wd
		}
	}

	if !enabled {
		stopActiveStoreLocked()
		return
	}

	path := filepath.Join(baseDir, "usage-history.sqlite")
	if store := Global(); store != nil && applyState.activePath == path {
		return
	}

	stopActiveStoreLocked()
	store := NewStore(path, 0)
	SetGlobal(store)
	applyState.activePath = path
	applyState.stop = make(chan struct{})
	applyState.done = store.StartAutoFlushWithDone(autoFlushInterval, applyState.stop)
	log.Infof("usage history enabled: %s", path)
}

func stopActiveStoreLocked() {
	if applyState.stop != nil {
		close(applyState.stop)
		if applyState.done != nil {
			<-applyState.done
		}
		applyState.stop = nil
		applyState.done = nil
	}
	if store := Global(); store != nil {
		if errClose := store.Close(); errClose != nil {
			log.WithError(errClose).Warn("usagehistory: failed to close store")
		}
		SetGlobal(nil)
	}
	applyState.activePath = ""
}
