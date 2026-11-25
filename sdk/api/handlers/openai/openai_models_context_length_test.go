package openai

import (
	"testing"

	"xinugate/internal/registry"
)

func TestEnrichOpenAIModelExposesDiscoveredContextLength(t *testing.T) {
	const (
		clientID = "test-enrich-context-length"
		modelID  = "nous/tencent/hy4-flash:free"
	)
	reg := registry.GetGlobalRegistry()
	reg.UnregisterClient(clientID)
	t.Cleanup(func() {
		reg.UnregisterClient(clientID)
	})
	reg.RegisterClient(clientID, "openai-compatible-nous", []*registry.ModelInfo{{
		ID:                  modelID,
		Object:              "model",
		OwnedBy:             "Nous",
		ContextLength:       1048576,
		MaxCompletionTokens: 65536,
	}})

	enriched := EnrichOpenAIModel(map[string]any{"id": modelID, "owned_by": "Nous"})
	if enriched.ContextLength == nil {
		t.Fatal("context_length is omitted, want 1048576")
	}
	if *enriched.ContextLength != 1048576 {
		t.Errorf("context_length = %d, want 1048576", *enriched.ContextLength)
	}
	if enriched.MaxInputTokens == nil || *enriched.MaxInputTokens != 1048576 {
		t.Errorf("max_input_tokens = %v, want 1048576", enriched.MaxInputTokens)
	}
	if enriched.MaxOutputTokens == nil {
		t.Fatal("max_output_tokens is omitted, want 65536")
	}
	if *enriched.MaxOutputTokens != 65536 {
		t.Errorf("max_output_tokens = %d, want 65536", *enriched.MaxOutputTokens)
	}
}
