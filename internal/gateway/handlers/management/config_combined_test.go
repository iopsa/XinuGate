package management

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"xinugate/internal/config"
	"xinugate/internal/config/appenv"
	"xinugate/internal/configsource"
)

func TestSaveConfigWithSettingsIsAtomicAndRestoresSecrets(t *testing.T) {
	gin.SetMode(gin.TestMode)
	store, err := appenv.Open(t.TempDir()+"/data.sqlite", "")
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	defer func() {
		_ = store.Close()
	}()
	raw := []byte("config-version: 8\nmanagement:\n  secret-key: server-hash\nserver:\n  port: 20128\n")
	if errSet := store.SetConfigDocument(context.Background(), raw); errSet != nil {
		t.Fatalf("SetConfigDocument() error = %v", errSet)
	}
	src := configsource.NewSQLite(store)
	handler := &Handler{cfg: &config.Config{}, configSource: src}

	body := `{"settings":{"debug":"true"},"config":"config-version: 8\nserver:\n  port: 20128\nobservability:\n  logs:\n    debug: false\nmanagement:\n  secret-key: injected\n"}`
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodPut, "/v8/management/config-save", strings.NewReader(body))
	c.Request.Header.Set("Content-Type", "application/json")
	c.Request.Header.Set("X-Redact-Secrets", "true")
	handler.SaveConfigWithSettings(c)

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", w.Code, w.Body.String())
	}
	value, _, errGet := store.GetSetting(context.Background(), "debug")
	if errGet != nil || value != "true" {
		t.Fatalf("debug setting = %q, %v; want true", value, errGet)
	}
	saved, errRead := src.Read()
	if errRead != nil {
		t.Fatalf("Read() error = %v", errRead)
	}
	text := string(saved)
	if !strings.Contains(text, "secret-key: $2") {
		t.Fatalf("server secret was not restored:\n%s", text)
	}
	if strings.Contains(text, "injected") {
		t.Fatalf("injected secret persisted:\n%s", text)
	}
	if !strings.Contains(text, "debug: true") {
		t.Fatalf("settings mirror missing from document:\n%s", text)
	}
}
