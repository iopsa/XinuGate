package configsource

import (
	"strings"
	"testing"
)

type memorySource struct{ data []byte }

func (s *memorySource) Read() ([]byte, error)    { return append([]byte(nil), s.data...), nil }
func (s *memorySource) Write(data []byte) error  { s.data = append([]byte(nil), data...); return nil }
func (s *memorySource) Revision() (int64, error) { return 1, nil }
func (s *memorySource) Kind() string             { return KindSQLite }

func TestUpdateNestedListUsesDocumentLayout(t *testing.T) {
	cases := []struct {
		name string
		data string
		want string
	}{
		{
			name: "legacy",
			data: "port: 20128\ndebug: true\n",
			want: "api-keys:\n  - first\n  - second\n",
		},
		{
			name: "v8",
			data: "config-version: 8\nserver:\n  port: 20128\n",
			want: "api-keys:\n  - first\n  - second\n",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			src := &memorySource{data: []byte(tc.data)}
			if err := UpdateNestedList(src, []string{"access", "api-keys"}, []string{"first", "second"}); err != nil {
				t.Fatalf("UpdateNestedList() error = %v", err)
			}
		})
	}

	legacy := &memorySource{data: []byte("port: 20128\n")}
	if err := UpdateNestedList(legacy, []string{"access", "api-keys"}, []string{"first", "second"}); err != nil {
		t.Fatalf("UpdateNestedList() error = %v", err)
	}
	if !strings.Contains(string(legacy.data), "api-keys:\n  - first\n  - second\n") {
		t.Fatalf("legacy document missing list:\n%s", legacy.data)
	}

	v8 := &memorySource{data: []byte("config-version: 8\nserver:\n  port: 20128\n")}
	if err := UpdateNestedList(v8, []string{"access", "api-keys"}, []string{"first", "second"}); err != nil {
		t.Fatalf("UpdateNestedList() error = %v", err)
	}
	written := string(v8.data)
	if !strings.Contains(written, "access:") ||
		!strings.Contains(written, "api-keys:\n    - first\n    - second\n") {
		t.Fatalf("v8 document missing nested list:\n%s", written)
	}
}
