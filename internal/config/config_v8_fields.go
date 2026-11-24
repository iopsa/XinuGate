package config

import (
	"reflect"
	"strings"
	"sync"
	"unicode"
)

// ConfigV8Field describes one editable leaf of the canonical v8 config tree.
// The Web UI uses this list to render the visual editor from the actual config
// schema instead of a hand-maintained subset of fields.
type ConfigV8Field struct {
	Path  string `json:"path"`
	Type  string `json:"type"`
	Label string `json:"label"`
	Tab   string `json:"tab"`
	Group string `json:"group"`
}

var (
	configV8FieldsOnce sync.Once
	configV8Fields     []ConfigV8Field
)

// ConfigV8Fields returns the canonical scalar/simple-list fields of the config
// document. Struct containers are skipped; their leaves are returned instead.
func ConfigV8Fields() []ConfigV8Field {
	configV8FieldsOnce.Do(func() {
		seen := make(map[string]struct{})
		fields := make([]ConfigV8Field, 0)
		for _, candidate := range allV8ConfigPaths() {
			indexes, ok := v8FieldIndexes[candidate.old]
			if !ok || len(indexes) == 0 {
				continue
			}
			fieldType := fieldTypeByIndex(reflect.TypeOf(Config{}), indexes)
			kind := configFieldKind(fieldType)
			if kind == "" {
				continue
			}
			path := candidate.current
			if _, duplicate := seen[path]; duplicate {
				continue
			}
			seen[path] = struct{}{}
			fields = append(fields, ConfigV8Field{
				Path:  path,
				Type:  kind,
				Label: configFieldLabel(path),
				Tab:   configFieldTab(path),
				Group: configFieldGroup(path),
			})
		}
		configV8Fields = fields
	})
	return append([]ConfigV8Field(nil), configV8Fields...)
}

func fieldTypeByIndex(t reflect.Type, indexes []int) reflect.Type {
	for _, index := range indexes {
		for t.Kind() == reflect.Pointer {
			t = t.Elem()
		}
		if t.Kind() != reflect.Struct || index >= t.NumField() {
			return nil
		}
		t = t.Field(index).Type
	}
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	return t
}

func configFieldKind(t reflect.Type) string {
	if t == nil {
		return ""
	}
	switch t.Kind() {
	case reflect.Bool:
		return "bool"
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64,
		reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64,
		reflect.Float32, reflect.Float64:
		return "number"
	case reflect.String:
		return "text"
	case reflect.Slice, reflect.Array:
		if t.Elem().Kind() == reflect.String {
			return "text"
		}
	}
	return ""
}

func configFieldLabel(path string) string {
	parts := strings.Split(path, ".")
	word := parts[len(parts)-1]
	segments := strings.FieldsFunc(word, func(r rune) bool { return r == '-' || r == '_' })
	for i, segment := range segments {
		runes := []rune(segment)
		if len(runes) == 0 {
			continue
		}
		runes[0] = unicode.ToUpper(runes[0])
		segments[i] = string(runes)
	}
	return strings.Join(segments, " ")
}

func configFieldGroup(path string) string {
	return configFieldLabel(strings.SplitN(path, ".", 2)[0])
}

func configFieldTab(path string) string {
	switch {
	case strings.HasPrefix(path, "server."), strings.HasPrefix(path, "config-version"):
		return "common"
	case strings.HasPrefix(path, "management."), strings.HasPrefix(path, "access."):
		return "connectivity"
	case strings.HasPrefix(path, "routing."), strings.HasPrefix(path, "requests."):
		return "network"
	case strings.HasPrefix(path, "observability."):
		return "logging"
	case strings.HasPrefix(path, "credentials.in-flight."):
		return "streaming"
	case strings.HasPrefix(path, "credentials."), strings.HasPrefix(path, "plugins."):
		return "advanced"
	default:
		return "payload"
	}
}
