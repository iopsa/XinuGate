package management

import (
	"bytes"
	"fmt"
	"io"
	"net/http"
	"reflect"
	"strings"

	"github.com/MoeForge/moego/json"
	"github.com/gin-gonic/gin"
	"gopkg.in/yaml.v3"
	"xinugate/internal/clienterror"
	"xinugate/internal/config"
	"xinugate/internal/configsource"
)

// ConfigV8ContextKey marks operations registered by the v8 API that save configuration.
const ConfigV8ContextKey = "management.config-v8"

// ConfigV8 serves the persisted configuration using v8 names. GET is a view;
// only a successful configuration mutation migrates the stored document.
//
// Reads return an ETag holding the SHA-256 of the on-disk config bytes.
// Writes honour an optional If-Match against that token, so a client can
// detect that another writer saved after its read (412) instead of silently
// overwriting the change. Without If-Match, writes stay unconditional.
func (h *Handler) ConfigV8(c *gin.Context) {
	h.mu.Lock()
	defer h.mu.Unlock()
	src := h.source()
	if src == nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "read_failed"})
		return
	}
	raw, err := src.Read()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "read_failed"})
		return
	}
	diskHash := config.ComputeSourceHash(raw)
	if c.Request.Method != http.MethodGet && !ifMatchSatisfied(c.Request.Header.Values("If-Match"), diskHash) {
		c.Header("ETag", configV8ETag(diskHash))
		c.JSON(http.StatusPreconditionFailed, gin.H{"error": "precondition_failed"})
		return
	}
	data, _, commentedSections, err := config.NormalizeConfigLayoutSilent(raw, true)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "invalid_config", "message": err.Error()})
		return
	}
	var doc yaml.Node
	if err = yaml.Unmarshal(data, &doc); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "invalid_config"})
		return
	}
	root := doc.Content[0]
	path := strings.Trim(c.Param("path"), "/")
	parts := []string{}
	if path != "" {
		parts = strings.Split(path, "/")
	}
	yamlRequest := strings.HasSuffix(c.FullPath(), "/config.yaml")
	redactSecrets := yamlRequest && strings.EqualFold(strings.TrimSpace(c.GetHeader("X-Redact-Secrets")), "true")
	if c.Request.Method == http.MethodGet {
		config.ProjectV8ConfigAliases(root, strings.Join(parts, "."))
		if !yamlRequest {
			if servers := configV8Node(root, v8ICEServersPath); servers != nil && servers.Kind == yaml.SequenceNode {
				for _, server := range servers.Content {
					deleteConfigV8Path(server, []string{"username"})
					deleteConfigV8Path(server, []string{"credential"})
				}
			}
			h.injectV8APIKeyAuthIndexesLocked(root, data)
		}
		value := configV8Node(root, parts)
		if value == nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "not_found"})
			return
		}
		c.Header("Cache-Control", "no-store")
		c.Header("ETag", configV8ETag(diskHash))
		if yamlRequest {
			if redactSecrets {
				var safeDoc yaml.Node
				if errUnmarshal := yaml.Unmarshal(data, &safeDoc); errUnmarshal != nil {
					c.JSON(http.StatusInternalServerError, gin.H{"error": "decode_failed"})
					return
				}
				if len(safeDoc.Content) > 0 {
					redactConfigV8Secrets(safeDoc.Content[0])
				}
				var safe bytes.Buffer
				encoder := yaml.NewEncoder(&safe)
				encoder.SetIndent(2)
				if errEncode := encoder.Encode(&safeDoc); errEncode != nil {
					_ = encoder.Close()
					c.JSON(http.StatusInternalServerError, gin.H{"error": "encode_failed"})
					return
				}
				if errClose := encoder.Close(); errClose != nil {
					c.JSON(http.StatusInternalServerError, gin.H{"error": "encode_failed"})
					return
				}
				c.Data(http.StatusOK, "application/yaml; charset=utf-8", safe.Bytes())
				return
			}
			c.Data(http.StatusOK, "application/yaml; charset=utf-8", data)
			return
		}
		var result any
		if err = value.Decode(&result); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "decode_failed"})
			return
		}
		c.JSON(http.StatusOK, result)
		return
	}
	before := cloneConfigV8Node(root)
	config.ProjectV8ConfigAliases(root, strings.Join(parts, "."))
	if c.Request.Method == http.MethodDelete {
		if len(parts) == 0 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "cannot_delete_config"})
			return
		}
		if !deleteConfigV8Path(root, parts) {
			c.JSON(http.StatusNotFound, gin.H{"error": "not_found"})
			return
		}
	} else {
		body, errRead := io.ReadAll(c.Request.Body)
		if errRead != nil {
			c.JSON(clienterror.HTTPStatusFromErrorOr(errRead, http.StatusBadRequest), gin.H{"error": "invalid_body"})
			return
		}
		if !yamlRequest && !json.Valid(body) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid_json"})
			return
		}
		var update yaml.Node
		if err = yaml.Unmarshal(body, &update); err != nil || len(update.Content) == 0 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid_body"})
			return
		}
		stripAPIKeysAuthIndexesFromUpdate(parts, &update)
		if len(parts) == 0 && update.Content[0].Kind != yaml.MappingNode {
			c.JSON(http.StatusBadRequest, gin.H{"error": "config_must_be_object"})
			return
		}
		if len(parts) == 0 {
			if err = config.NormalizeV8ConfigAliases(update.Content[0]); err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": "invalid_config", "message": err.Error()})
				return
			}
		}
		// Paths identify YAML keys, never array indexes. Lists are replaced whole.
		dst := root
		for _, part := range parts {
			if part == "" || dst.Kind != yaml.MappingNode {
				c.JSON(http.StatusBadRequest, gin.H{"error": "invalid_path"})
				return
			}
			next := configV8Node(dst, []string{part})
			if next == nil {
				next = &yaml.Node{Kind: yaml.MappingNode, Tag: "!!map"}
				dst.Content = append(dst.Content, &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: part}, next)
			}
			dst = next
		}
		if c.Request.Method == http.MethodPatch {
			mergeConfigV8Patch(dst, update.Content[0])
		} else {
			if len(parts) == 0 {
				doc.HeadComment = update.HeadComment
				doc.FootComment = update.FootComment
			}
			if dst.Kind == yaml.ScalarNode && update.Content[0].Kind == yaml.ScalarNode {
				update.Content[0].HeadComment = dst.HeadComment
				update.Content[0].LineComment = dst.LineComment
				update.Content[0].FootComment = dst.FootComment
			}
			*dst = *update.Content[0]
		}
		if redactSecrets {
			restoreConfigV8Secrets(root, before)
		}
	}
	if err = config.NormalizeV8ConfigAliases(root); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid_config", "message": err.Error()})
		return
	}
	if !yamlRequest && c.Request.Method != http.MethodDelete {
		preserveV8TURNSecrets(root, before)
	}
	// Revisions are owned by Home and must not become ordinary editable settings.
	for _, field := range []string{"credentials/concurrency/lifecycle-config-revision", "credentials/concurrency/observation-barrier-revision", "plugins/auth-revision"} {
		old := configV8Node(before, strings.Split(field, "/"))
		next := configV8Node(root, strings.Split(field, "/"))
		var a, b any
		if old != nil {
			_ = old.Decode(&a)
		}
		if next != nil {
			_ = next.Decode(&b)
		}
		if !reflect.DeepEqual(a, b) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "read_only_field", "field": field})
			return
		}
	}
	stripAPIKeysAuthIndexesFromRoot(root)
	config.NormalizeCollectionNodeStyles(root)
	data, err = yaml.Marshal(&doc)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid_config", "message": err.Error()})
		return
	}
	next, err := config.ParseConfigBytes(data)
	if err != nil {
		c.JSON(http.StatusUnprocessableEntity, gin.H{"error": "invalid_config", "message": err.Error()})
		return
	}
	if err = config.ValidateV8Config(data); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid_config", "message": err.Error()})
		return
	}
	var finalCommented []config.ArchivedV8Section
	data, _, finalCommented, err = config.NormalizeConfigLayoutSilent(data, true)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid_config", "message": err.Error()})
		return
	}
	// Save the validated canonical tree directly: projecting runtime defaults
	// back onto it loses explicit nulls, empty maps, and opaque plugin settings.
	if err = configsource.Write(src, data); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "write_failed", "message": err.Error()})
		return
	}
	// Keep the settings table aligned with the saved document, like
	// PutConfigYAML does: the settings table is the source of truth on
	// reload, so a document-only write of a SQLite-owned field (e.g.
	// management.disable-control-panel) would otherwise be reverted on
	// the next reload. Idempotent — SetSetting upserts the same values,
	// so a later v0/config-save sync of the same document is a no-op.
	if sqliteSource, ok := src.(*configsource.SQLite); ok && sqliteSource.Store != nil {
		if stored, errRead := src.Read(); errRead == nil {
			syncSettingsFromDocument(c.Request.Context(), sqliteSource.Store, stored)
		}
	}
	// Emit migration warnings only after the migrated document is persisted
	// and only for sections whose archived comment block is in the written document.
	config.WarnUnrecognizedV8Sections(config.FilterArchivedV8Sections(data, commentedSections))
	config.WarnUnrecognizedV8Sections(finalCommented)
	// Runtime-only ownership state is never sourced from an uploaded YAML document.
	next.Home = h.cfg.Home
	// The source may normalize the bytes, so report the version actually
	// persisted. If it cannot be read back, omit the ETag instead of guessing one.
	// Like Home, SourceHash keeps its runtime owner and is published by the
	// reload, so it is not overwritten on next here.
	if saved, errSaved := src.Read(); errSaved == nil {
		c.Header("ETag", configV8ETag(config.ComputeSourceHash(saved)))
	}
	prevSecretHash := ""
	if h.cfg != nil {
		prevSecretHash = h.cfg.RemoteManagement.SecretKey
	}
	h.cfg = next
	nextSecretHash := ""
	if next != nil {
		nextSecretHash = next.RemoteManagement.SecretKey
	}
	if prevSecretHash != nextSecretHash {
		h.authCache.invalidate()
	}
	snapshot := h.reloadSnapshotConfigLocked()
	h.reloadConfigAfterManagementSaveAsync(c.Request.Context(), snapshot)
	c.JSON(http.StatusOK, gin.H{"status": "ok", "config-version": 8})
}

// configV8ETag renders a config source hash as a strong ETag.
func configV8ETag(hash string) string {
	return `"` + hash + `"`
}

// ifMatchSatisfied reports whether the optional If-Match header lines pass
// the RFC 9110 strong comparison against currentHash. Repeated lines form
// one list. An absent header always passes; a present but blank header
// carries no tag and fails; the whole field "*" matches any current
// version; weak and malformed entity tags never match.
func ifMatchSatisfied(values []string, currentHash string) bool {
	if len(values) == 0 {
		return true
	}
	field := strings.TrimSpace(strings.Join(values, ","))
	if field == "*" {
		return true
	}
	for _, tag := range splitEntityTagList(field) {
		tag = strings.TrimSpace(tag)
		if len(tag) >= 2 && tag[0] == '"' && tag[len(tag)-1] == '"' && !strings.Contains(tag[1:len(tag)-1], `"`) && tag[1:len(tag)-1] == currentHash {
			return true
		}
	}
	return false
}

// splitEntityTagList splits an If-Match field value on list commas. A comma
// inside a quoted entity tag is tag content, not a separator.
func splitEntityTagList(field string) []string {
	parts := []string{}
	start := 0
	quoted := false
	for i := 0; i < len(field); i++ {
		switch field[i] {
		case '"':
			quoted = !quoted
		case ',':
			if !quoted {
				parts = append(parts, field[start:i])
				start = i + 1
			}
		}
	}
	return append(parts, field[start:])
}

var v8ICEServersPath = []string{"oauth", "providers", "codex", "live-media-relay", "ice-servers"}

// redactedConfigV8Paths are never returned to the source editor. The editor
// sends a redacted document back with X-Redact-Secrets, and the server restores
// the authoritative values before validating and persisting it.
var redactedConfigV8Paths = [][]string{
	{"management", "secret-key"},
	{"management", "encryption-key"},
	{"api-keys"},
	{"server", "github-token"},
}

const maskedAPIKeyPrefix = "__XG_MASKED__"

var apiKeysPath = []string{"access", "api-keys"}

// maskedAPIKey keeps the index so the server can restore the real key after a
// save. Only a short prefix is exposed to the browser.
func maskedAPIKey(index int, key string) string {
	prefix := strings.TrimSpace(key)
	if len(prefix) > 8 {
		prefix = prefix[:8]
	}
	return fmt.Sprintf("%s%d:%s…", maskedAPIKeyPrefix, index+1, prefix)
}

func redactConfigV8Secrets(root *yaml.Node) {
	for _, path := range redactedConfigV8Paths {
		deleteConfigV8Path(root, path)
	}
	redactAPIKeys(root)
	redactV8TURNSecrets(root)
}

func restoreConfigV8Secrets(root, before *yaml.Node) {
	// A redacted path that is absent or empty in the uploaded document keeps
	// its stored value: the editor never saw the secret, so an absent value
	// means "unchanged" (this is what makes an untouched round-trip safe).
	// A non-empty value is a deliberate rotation typed by the user — e.g. a
	// new management key in the Config Panel — and is kept. This matches
	// restoreAPIKeys, which already keeps real new keys and only replaces
	// masked placeholders.
	//
	// This is a round-trip safety net, not an authorization boundary: a
	// client that can authenticate to the management API can already write
	// any value to these paths by uploading without X-Redact-Secrets (the
	// restore step is skipped entirely then).
	for _, path := range redactedConfigV8Paths {
		if incoming := configV8Node(root, path); incoming != nil && incoming.Kind == yaml.ScalarNode && strings.TrimSpace(incoming.Value) != "" {
			continue
		}
		if old := configV8Node(before, path); old != nil {
			setConfigV8Path(root, path, cloneConfigV8Node(old))
		} else {
			deleteConfigV8Path(root, path)
		}
	}
	restoreAPIKeys(root, before)
	restoreV8TURNSecrets(root, before)
}

func redactAPIKeys(root *yaml.Node) {
	node := configV8Node(root, apiKeysPath)
	if node == nil || node.Kind != yaml.SequenceNode {
		return
	}
	for i, item := range node.Content {
		if item.Kind != yaml.ScalarNode {
			continue
		}
		item.Value = maskedAPIKey(i, item.Value)
		item.Tag = "!!str"
	}
}

// restoreAPIKeys replaces mask placeholders with the authoritative keys from
// the stored document. Real new keys typed by the user are kept.
func restoreAPIKeys(root, before *yaml.Node) {
	node := configV8Node(root, apiKeysPath)
	if node == nil || node.Kind != yaml.SequenceNode {
		return
	}
	var stored []string
	if previous := configV8Node(before, apiKeysPath); previous != nil && previous.Kind == yaml.SequenceNode {
		for _, item := range previous.Content {
			if item.Kind == yaml.ScalarNode {
				stored = append(stored, item.Value)
			}
		}
	}
	restored := make([]*yaml.Node, 0, len(node.Content))
	seen := make(map[string]struct{}, len(node.Content))
	for _, item := range node.Content {
		if item.Kind != yaml.ScalarNode {
			restored = append(restored, item)
			continue
		}
		value := item.Value
		if strings.HasPrefix(value, maskedAPIKeyPrefix) {
			var index int
			if _, errScan := fmt.Sscanf(value, maskedAPIKeyPrefix+"%d:", &index); errScan != nil || index < 1 || index > len(stored) {
				continue
			}
			value = stored[index-1]
		}
		if _, duplicate := seen[value]; duplicate {
			continue
		}
		seen[value] = struct{}{}
		copyItem := cloneConfigV8Node(item)
		copyItem.Value = value
		restored = append(restored, copyItem)
	}
	node.Content = restored
}

func redactV8TURNSecrets(root *yaml.Node) {
	servers := configV8Node(root, v8ICEServersPath)
	if servers == nil || servers.Kind != yaml.SequenceNode {
		return
	}
	for _, server := range servers.Content {
		deleteConfigV8Path(server, []string{"username"})
		deleteConfigV8Path(server, []string{"credential"})
	}
}

// restoreV8TURNSecrets enforces the server-side values for TURN credentials.
// Matching by URL prevents a client from injecting credentials into a new or
// renamed server entry.
func restoreV8TURNSecrets(root, before *yaml.Node) {
	next := configV8Node(root, v8ICEServersPath)
	previous := configV8Node(before, v8ICEServersPath)
	if next == nil || next.Kind != yaml.SequenceNode {
		return
	}
	for _, server := range next.Content {
		urls := configV8Node(server, []string{"urls"})
		var newURLs []string
		if urls == nil || urls.Decode(&newURLs) != nil {
			newURLs = nil
		}
		var matched *yaml.Node
		if previous != nil && previous.Kind == yaml.SequenceNode {
			for _, old := range previous.Content {
				oldURLs := configV8Node(old, []string{"urls"})
				var previousURLs []string
				if oldURLs == nil || oldURLs.Decode(&previousURLs) != nil {
					continue
				}
				if reflect.DeepEqual(newURLs, previousURLs) {
					matched = old
					break
				}
			}
		}
		for _, name := range []string{"username", "credential"} {
			secret := configV8Node(matched, []string{name})
			if secret == nil {
				deleteConfigV8Path(server, []string{name})
				continue
			}
			setConfigV8Path(server, []string{name}, cloneConfigV8Node(secret))
		}
	}
}

func setConfigV8Path(root *yaml.Node, parts []string, value *yaml.Node) bool {
	if root == nil || len(parts) == 0 {
		return false
	}
	for i := 0; i < len(parts)-1; i++ {
		next := configV8Node(root, []string{parts[i]})
		if next == nil {
			root.Content = append(root.Content,
				&yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: parts[i]},
				&yaml.Node{Kind: yaml.MappingNode, Tag: "!!map"})
			next = root.Content[len(root.Content)-1]
		}
		if next.Kind != yaml.MappingNode {
			next.Kind = yaml.MappingNode
			next.Tag = "!!map"
			next.Content = nil
		}
		root = next
	}
	key := parts[len(parts)-1]
	found := false
	for i := 0; i+1 < len(root.Content); i += 2 {
		if root.Content[i].Value == key {
			*root.Content[i+1] = *cloneConfigV8Node(value)
			found = true
		}
	}
	if found {
		return true
	}
	root.Content = append(root.Content,
		&yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: key},
		cloneConfigV8Node(value))
	return true
}

// JSON reads redact TURN secrets. Preserve omitted credentials when a client
// writes that JSON back, matching by endpoint rather than array position so a
// changed URL cannot inherit credentials for a different server. Explicit empty
// strings/null clear a secret; YAML writes retain full replacement semantics.
func preserveV8TURNSecrets(root, before *yaml.Node) {
	next := configV8Node(root, v8ICEServersPath)
	previous := configV8Node(before, v8ICEServersPath)
	if next == nil || previous == nil || next.Kind != yaml.SequenceNode || previous.Kind != yaml.SequenceNode {
		return
	}
	matched := make([]bool, len(previous.Content))
	for _, server := range next.Content {
		urls := configV8Node(server, []string{"urls"})
		if urls == nil {
			continue
		}
		var newURLs []string
		if urls.Decode(&newURLs) != nil {
			continue
		}
		for i, old := range previous.Content {
			if matched[i] {
				continue
			}
			oldURLs := configV8Node(old, []string{"urls"})
			var previousURLs []string
			if oldURLs == nil || oldURLs.Decode(&previousURLs) != nil || !reflect.DeepEqual(newURLs, previousURLs) {
				continue
			}
			matched[i] = true
			for _, name := range []string{"username", "credential"} {
				if configV8Node(server, []string{name}) == nil {
					if secret := configV8Node(old, []string{name}); secret != nil {
						server.Content = append(server.Content, &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: name}, cloneConfigV8Node(secret))
					}
				}
			}
			break
		}
	}
}

func configV8Node(root *yaml.Node, parts []string) *yaml.Node {
	for _, part := range parts {
		if root == nil || root.Kind != yaml.MappingNode {
			return nil
		}
		var next *yaml.Node
		for i := 0; i < len(root.Content); i += 2 {
			if root.Content[i].Value == part {
				next = root.Content[i+1]
				break
			}
		}
		root = next
	}
	return root
}

// deleteConfigV8Path prunes only empty ancestors of the removed field. Other
// explicit empty maps can carry inheritance or plugin semantics and stay intact.
func deleteConfigV8Path(root *yaml.Node, parts []string) bool {
	if root == nil || root.Kind != yaml.MappingNode || len(parts) == 0 {
		return false
	}
	for i := 0; i < len(root.Content); i += 2 {
		if root.Content[i].Value != parts[0] {
			continue
		}
		if len(parts) > 1 {
			child := root.Content[i+1]
			if !deleteConfigV8Path(child, parts[1:]) {
				return false
			}
			if len(child.Content) > 0 {
				return true
			}
		}
		root.Content = append(root.Content[:i], root.Content[i+2:]...)
		return true
	}
	return false
}

func cloneConfigV8Node(node *yaml.Node) *yaml.Node {
	copy := *node
	copy.Content = make([]*yaml.Node, len(node.Content))
	for i, child := range node.Content {
		copy.Content[i] = cloneConfigV8Node(child)
	}
	return &copy
}

// Unlike JSON merge-patch, null is retained: optional key overrides use it to
// inherit the group value. DELETE is the explicit field-removal operation.
func mergeConfigV8Patch(dst, src *yaml.Node) {
	if dst.Kind != yaml.MappingNode || src.Kind != yaml.MappingNode {
		if dst.Kind == yaml.ScalarNode && src.Kind == yaml.ScalarNode {
			copy := *src
			copy.HeadComment, copy.LineComment, copy.FootComment = dst.HeadComment, dst.LineComment, dst.FootComment
			*dst = copy
			return
		}
		*dst = *src
		return
	}
	for i := 0; i < len(src.Content); i += 2 {
		key, value := src.Content[i], src.Content[i+1]
		if old := configV8Node(dst, []string{key.Value}); old != nil {
			mergeConfigV8Patch(old, value)
		} else {
			dst.Content = append(dst.Content, key, value)
		}
	}
}
