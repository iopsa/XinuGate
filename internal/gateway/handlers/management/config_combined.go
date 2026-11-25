package management

import (
	"bytes"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"gopkg.in/yaml.v3"
	"xinugate/internal/config"
	"xinugate/internal/configsource"
)

type configSaveRequest struct {
	Settings map[string]string `json:"settings"`
	Config   string            `json:"config"`
}

func configScalarAtPath(data []byte, path []string) (string, bool) {
	var doc yaml.Node
	if err := yaml.Unmarshal(data, &doc); err != nil || len(doc.Content) == 0 {
		return "", false
	}
	node := doc.Content[0]
	for _, part := range path {
		if node.Kind != yaml.MappingNode {
			return "", false
		}
		var next *yaml.Node
		for i := 0; i+1 < len(node.Content); i += 2 {
			if node.Content[i].Value == part {
				next = node.Content[i+1]
				break
			}
		}
		if next == nil {
			return "", false
		}
		node = next
	}
	if node.Kind != yaml.ScalarNode {
		return "", false
	}
	return node.Value, true
}

// SaveConfigWithSettings applies settings and the full config document in one
// SQLite transaction. The document may be redacted with X-Redact-Secrets; the
// authoritative values are restored before validation and persistence.
func (h *Handler) SaveConfigWithSettings(c *gin.Context) {
	h.mu.Lock()
	defer h.mu.Unlock()

	src := h.source()
	if src == nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "write_failed", "message": "no config source configured"})
		return
	}
	sqliteSource, ok := src.(*configsource.SQLite)
	if !ok || sqliteSource.Store == nil {
		c.JSON(http.StatusNotImplemented, gin.H{"error": "combined_save_requires_sqlite"})
		return
	}

	raw, err := src.Read()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "read_failed", "message": err.Error()})
		return
	}
	if !ifMatchSatisfied(c.Request.Header.Values("If-Match"), config.ComputeSourceHash(raw)) {
		c.Header("ETag", configV8ETag(config.ComputeSourceHash(raw)))
		c.JSON(http.StatusPreconditionFailed, gin.H{"error": "precondition_failed"})
		return
	}

	var req configSaveRequest
	if errBind := c.ShouldBindJSON(&req); errBind != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid_body"})
		return
	}
	for key := range req.Settings {
		if !writableSettingKey(key) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "unknown_or_read_only_setting", "key": key})
			return
		}
	}

	serverView, _, _, errNormalize := config.NormalizeConfigLayoutSilent(raw, true)
	if errNormalize != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "read_failed", "message": errNormalize.Error()})
		return
	}
	document := []byte(req.Config)
	var normalized []byte
	if c.GetHeader("X-Redact-Secrets") == "true" {
		var serverNode, clientNode yaml.Node
		if errUnmarshal := yaml.Unmarshal(serverView, &serverNode); errUnmarshal != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "read_failed"})
			return
		}
		if errUnmarshal := yaml.Unmarshal(document, &clientNode); errUnmarshal != nil {
			c.JSON(http.StatusUnprocessableEntity, gin.H{"error": "invalid_config", "message": errUnmarshal.Error()})
			return
		}
		if len(serverNode.Content) > 0 && len(clientNode.Content) > 0 {
			restoreConfigV8Secrets(clientNode.Content[0], serverNode.Content[0])
		}
		var restored bytes.Buffer
		encoder := yaml.NewEncoder(&restored)
		encoder.SetIndent(2)
		if errEncode := encoder.Encode(&clientNode); errEncode != nil {
			_ = encoder.Close()
			c.JSON(http.StatusUnprocessableEntity, gin.H{"error": "invalid_config", "message": errEncode.Error()})
			return
		}
		_ = encoder.Close()
		document = restored.Bytes()
	}

	// Keep the SQLite settings table and its document paths aligned even when a
	// client only sends the settings half of the change.
	for key, value := range req.Settings {
		path, mapped := sqliteDocumentPaths[key]
		if !mapped {
			continue
		}
		updated, errUpdate := config.UpdateNestedScalarYAML(document, config.ResolveDocumentPath(document, strings.Join(path, ".")), value)
		if errUpdate != nil {
			c.JSON(http.StatusUnprocessableEntity, gin.H{"error": "invalid_config", "message": errUpdate.Error()})
			return
		}
		document = updated
	}
	// The visual editor works on the document only. Mirror SQLite-owned paths
	// back into the settings table so its values stay authoritative at runtime.
	if req.Settings == nil {
		req.Settings = make(map[string]string)
	}
	for key, path := range sqliteDocumentPaths {
		if _, provided := req.Settings[key]; provided {
			continue
		}
		if value, ok := configScalarAtPath(document, config.ResolveDocumentPath(document, strings.Join(path, "."))); ok {
			req.Settings[key] = value
		}
	}

	normalized, _, errNormalize = config.NormalizeConfigData(document)
	if errNormalize != nil {
		c.JSON(http.StatusUnprocessableEntity, gin.H{"error": "invalid_config", "message": errNormalize.Error()})
		return
	}
	if errValidate := config.ValidateV8Config(normalized); errValidate != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid_config", "message": errValidate.Error()})
		return
	}
	var finalCommented []config.ArchivedV8Section
	normalized, _, finalCommented, errNormalize = config.NormalizeConfigLayoutSilent(normalized, true)
	if errNormalize != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid_config", "message": errNormalize.Error()})
		return
	}

	if errSave := sqliteSource.Store.ApplySettingsAndConfigDocument(c.Request.Context(), req.Settings, normalized); errSave != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "write_failed", "message": errSave.Error()})
		return
	}
	// Warn only after the document is persisted, mirroring the YAML upload
	// flow: unknown sections were preserved, not dropped.
	config.WarnUnrecognizedV8Sections(finalCommented)
	next, errLoad := configsource.Load(src, false)
	if errLoad != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "reload_failed", "message": errLoad.Error()})
		return
	}
	next.Home = h.cfg.Home
	h.cfg = next
	if saved, errRead := src.Read(); errRead == nil {
		c.Header("ETag", configV8ETag(config.ComputeSourceHash(saved)))
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "changed": []string{"config", "settings"}})
}
