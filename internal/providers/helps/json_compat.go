package helps

import "github.com/MoeForge/moego/ojson"

// setJSONField sets a field on a JSON document via ojson.Doc. It returns the
// serialized document so callers can keep the existing value-reassignment flow.
func setJSONField(data []byte, path string, value any) ([]byte, error) {
	doc := ojson.NewDoc(data)
	if err := doc.Set(path, value); err != nil {
		return data, err
	}
	return doc.Bytes(), nil
}

// setRawJSONField sets a raw JSON field on a JSON document via ojson.Doc.
func setRawJSONField(data []byte, path string, value []byte) ([]byte, error) {
	doc := ojson.NewDoc(data)
	if err := doc.SetRawBytes(path, value); err != nil {
		return data, err
	}
	return doc.Bytes(), nil
}
