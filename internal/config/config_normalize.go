package config

import "gopkg.in/yaml.v3"

// NormalizeConfigData validates and normalizes a raw configuration document
// without touching a file. It mirrors the normalization performed by the v8
// management writer so SQLite-backed documents follow the same rules. The
// returned archived sections are for callers to report only after a successful
// write; normalization itself has no side effects.
func NormalizeConfigData(data []byte) ([]byte, []ArchivedV8Section, error) {
	var doc yaml.Node
	if err := yaml.Unmarshal(data, &doc); err != nil {
		return nil, nil, err
	}
	var commented []ArchivedV8Section
	if len(doc.Content) > 0 && IsV8ConfigLayout(doc.Content[0]) {
		normalized, _, archived, err := NormalizeConfigLayoutSilent(data, true)
		if err != nil {
			return nil, nil, err
		}
		data, commented = normalized, archived
	}
	return NormalizeCommentIndentation(data), commented, nil
}
