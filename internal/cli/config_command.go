package cmd

import (
	"bytes"
	"fmt"
	"os"
	"os/exec"
	"strings"

	"gopkg.in/yaml.v3"
	"xinugate/internal/config"
	"xinugate/internal/config/appenv"
	"xinugate/internal/configsource"
)

// ConfigCommand reads or edits the SQLite config document. Unlike a raw sqlite3
// UPDATE it understands the application encryption key and validates writes.
func ConfigCommand(args []string) error {
	settings, errLoad := appenv.Load()
	if errLoad != nil {
		return errLoad
	}
	store, errOpen := appenv.Open(settings.DBPath, settings.EncryptionKey)
	if errOpen != nil {
		return errOpen
	}
	defer func() {
		_ = store.Close()
	}()
	source := configsource.NewSQLite(store)

	if len(args) == 0 {
		fmt.Println("usage: xinugate config get [path] | set <path> <value> | edit")
		return nil
	}
	switch args[0] {
	case "get":
		if len(args) > 2 {
			return fmt.Errorf("usage: xinugate config get [path]")
		}
		path := ""
		if len(args) == 2 {
			path = args[1]
		}
		data, errRead := source.Read()
		if errRead != nil {
			return errRead
		}
		value, errValue := configValueAtPath(data, path)
		if errValue != nil {
			return errValue
		}
		fmt.Println(value)
		return nil
	case "set":
		if len(args) != 3 {
			return fmt.Errorf("usage: xinugate config set <path> <value>")
		}
		return configsource.UpdateNestedScalar(source, strings.Split(args[1], "."), args[2])
	case "edit":
		if len(args) != 1 {
			return fmt.Errorf("usage: xinugate config edit")
		}
		return editConfigDocument(source)
	default:
		return fmt.Errorf("unknown config command %q", args[0])
	}
}

// configValueAtPath resolves a canonical v8 path against either v8 or legacy
// documents and returns either the scalar value or the serialized subtree.
func configValueAtPath(data []byte, path string) (string, error) {
	if strings.TrimSpace(path) == "" {
		return string(data), nil
	}
	var doc yaml.Node
	if errUnmarshal := yaml.Unmarshal(data, &doc); errUnmarshal != nil {
		return "", errUnmarshal
	}
	if len(doc.Content) == 0 {
		return "", fmt.Errorf("empty config document")
	}
	node := doc.Content[0]
	for _, part := range config.ResolveDocumentPath(data, path) {
		if node.Kind != yaml.MappingNode {
			return "", fmt.Errorf("path %q is not a mapping", path)
		}
		var next *yaml.Node
		for i := 0; i+1 < len(node.Content); i += 2 {
			if node.Content[i].Value == part {
				next = node.Content[i+1]
				break
			}
		}
		if next == nil {
			return "", fmt.Errorf("path %q not found", path)
		}
		node = next
	}
	if node.Kind == yaml.ScalarNode {
		return node.Value, nil
	}
	var out bytes.Buffer
	encoder := yaml.NewEncoder(&out)
	encoder.SetIndent(2)
	if errEncode := encoder.Encode(node); errEncode != nil {
		_ = encoder.Close()
		return "", errEncode
	}
	if errClose := encoder.Close(); errClose != nil {
		return "", errClose
	}
	return out.String(), nil
}

func editConfigDocument(source configsource.Source) error {
	editor := strings.TrimSpace(os.Getenv("EDITOR"))
	if editor == "" {
		return fmt.Errorf("EDITOR is required for 'xinugate config edit'")
	}
	data, errRead := source.Read()
	if errRead != nil {
		return errRead
	}
	file, errCreate := os.CreateTemp("", "xinugate-config-*.yaml")
	if errCreate != nil {
		return errCreate
	}
	path := file.Name()
	defer func() {
		_ = os.Remove(path)
	}()
	if _, errWrite := file.Write(data); errWrite != nil {
		_ = file.Close()
		return errWrite
	}
	if errClose := file.Close(); errClose != nil {
		return errClose
	}

	parts := strings.Fields(editor)
	cmd := exec.Command(parts[0], append(parts[1:], path)...)
	cmd.Stdin = os.Stdin
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	if errRun := cmd.Run(); errRun != nil {
		return errRun
	}
	updated, errReadBack := os.ReadFile(path)
	if errReadBack != nil {
		return errReadBack
	}
	if bytes.Equal(updated, data) {
		fmt.Println("config document unchanged")
		return nil
	}
	// P1-29: same class of fix as the v0 raw-YAML path (fase 1): a document
	// with TLS enabled but cert/key empty would fail the next server start,
	// so reject it here before the write lands.
	if errValidate := config.ValidateTLSConfig(updated); errValidate != nil {
		return fmt.Errorf("refusing to save invalid config: %w", errValidate)
	}
	return configsource.Write(source, updated)
}
