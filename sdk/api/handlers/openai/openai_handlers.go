// Package openai provides HTTP handlers for OpenAI API endpoints.
// This package implements the OpenAI-compatible API interface, including model listing
// and chat completion functionality. It supports both streaming and non-streaming responses,
// and manages a pool of clients to interact with backend services.
// The handlers translate OpenAI API requests to the appropriate backend format and
// convert responses back to OpenAI-compatible format.
package openai

import (
	"bytes"
	"context"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/MoeForge/moego/json"
	"github.com/MoeForge/moego/ojson"
	"github.com/gin-gonic/gin"
	codexmodels "xinugate/internal/client/codex/models"
	"xinugate/internal/clienterror"
	. "xinugate/internal/constant"
	"xinugate/internal/interfaces"
	"xinugate/internal/modelname"
	"xinugate/internal/registry"
	responsesconverter "xinugate/internal/translator/openai/openai/responses"
	"xinugate/internal/usagehistory"
	"xinugate/internal/util"
	"xinugate/sdk/api/handlers"
)

// OpenAIAPIHandler contains the handlers for OpenAI API endpoints.
// It holds a pool of clients to interact with the backend service.
type OpenAIAPIHandler struct {
	*handlers.BaseAPIHandler
}

// NewOpenAIAPIHandler creates a new OpenAI API handlers instance.
// It takes an BaseAPIHandler instance as input and returns an OpenAIAPIHandler.
//
// Parameters:
//   - apiHandlers: The base API handlers instance
//
// Returns:
//   - *OpenAIAPIHandler: A new OpenAI API handlers instance
func NewOpenAIAPIHandler(apiHandlers *handlers.BaseAPIHandler) *OpenAIAPIHandler {
	return &OpenAIAPIHandler{
		BaseAPIHandler: apiHandlers,
	}
}

// HandlerType returns the identifier for this handler implementation.
func (h *OpenAIAPIHandler) HandlerType() string {
	return OpenAI
}

// Models returns the OpenAI-compatible model metadata supported by this handler.
func (h *OpenAIAPIHandler) Models() []map[string]any {
	// Get dynamic models from the global registry
	modelRegistry := registry.GetGlobalRegistry()
	return modelRegistry.GetAvailableModels("openai")
}

// OpenAIModels handles the /v1/models endpoint.
// It returns a list of available AI models with their capabilities
// and specifications in OpenAI-compatible format.

// The field order in this struct is EXACT and matches OmniRoute's response format:
//  1. id
//  2. object
//  3. created
//  4. owned_by
//  5. permission
//  6. root
//  7. parent
//  8. capabilities
//  9. input_modalities
//
// 10. output_modalities
// 11. thinking
// 12. supportsThinking
// 13. context_length
// 14. max_output_tokens
// 15. max_input_tokens
// 16. name
// 17. pricing
type OpenAIModelResponse struct {
	ID               string              `json:"id"`
	Object           string              `json:"object"`
	Created          int64               `json:"created"`
	OwnedBy          string              `json:"owned_by"`
	Permission       []any               `json:"permission"`
	Root             string              `json:"root"`
	Parent           *string             `json:"parent"`
	Capabilities     OpenAICapabilities  `json:"capabilities"`
	InputModalities  []string            `json:"input_modalities,omitempty"`
	OutputModalities []string            `json:"output_modalities,omitempty"`
	Thinking         *bool               `json:"thinking,omitempty"`
	SupportsThinking *bool               `json:"supportsThinking,omitempty"`
	ContextLength    *int                `json:"context_length,omitempty"`
	MaxOutputTokens  *int                `json:"max_output_tokens,omitempty"`
	MaxInputTokens   *int                `json:"max_input_tokens,omitempty"`
	Name             string              `json:"name,omitempty"`
	Pricing          *OpenAIModelPricing `json:"pricing,omitempty"`
}

// OpenAICapabilities represents model capabilities in OmniRoute format.
// Serialized in order: thinking, supportsThinking, vision, tool_calling, reasoning.
// Fields with nil values are omitted.
type OpenAICapabilities struct {
	Thinking         *bool `json:"thinking,omitempty"`
	SupportsThinking *bool `json:"supportsThinking,omitempty"`
	Vision           *bool `json:"vision,omitempty"`
	ToolCalling      *bool `json:"tool_calling,omitempty"`
	Reasoning        *bool `json:"reasoning,omitempty"`
}

// OpenAIModelPricing holds estimated per-model token prices in USD per 1M tokens.
// Serialized in order: input, output, cached, reasoning, cache_creation.
type OpenAIModelPricing struct {
	Input         float64 `json:"input"`
	Output        float64 `json:"output"`
	Cached        float64 `json:"cached"`
	Reasoning     float64 `json:"reasoning"`
	CacheCreation float64 `json:"cache_creation"`
}

// OpenAIModelListResponse is the top-level response envelope for GET /v1/models.
type OpenAIModelListResponse struct {
	Object string                `json:"object"`
	Data   []OpenAIModelResponse `json:"data"`
}

// OpenAIModels handles the /v1/models endpoint.
// It returns a list of available AI models with their capabilities
// and specifications in OpenAI-compatible format matching OmniRoute.

func EnrichOpenAIModel(model map[string]any) OpenAIModelResponse {
	id, _ := model["id"].(string)
	id = strings.TrimSpace(id)
	root := id
	if idx := strings.LastIndex(id, "/"); idx != -1 && idx+1 < len(id) {
		root = id[idx+1:]
	}
	rootLower := strings.ToLower(root)

	info := registry.LookupModelInfo(id)
	if info == nil && root != id {
		info = registry.LookupModelInfo(root)
	}

	// Determine owned_by
	ownedBy, _ := model["owned_by"].(string)
	ownedBy = strings.TrimSpace(ownedBy)
	if ownedBy == "" && info != nil && info.OwnedBy != "" {
		ownedBy = strings.TrimSpace(info.OwnedBy)
	}
	if ownedBy == "" {
		if idx := strings.Index(id, "/"); idx != -1 {
			ownedBy = id[:idx]
		} else if strings.Contains(rootLower, "moonshot") || strings.HasPrefix(rootLower, "kimi") {
			ownedBy = "moonshot"
		} else if strings.Contains(rootLower, "gemini") {
			ownedBy = "google"
		} else if strings.Contains(rootLower, "claude") {
			ownedBy = "anthropic"
		} else if strings.Contains(rootLower, "grok") {
			ownedBy = "xai"
		} else if strings.Contains(rootLower, "deepseek") {
			ownedBy = "deepseek"
		} else if strings.Contains(rootLower, "qwen") {
			ownedBy = "qwen"
		} else {
			ownedBy = "openai"
		}
	}

	// Created timestamp
	var created int64
	if c, ok := model["created"].(int64); ok && c > 0 {
		created = c
	} else if cFloat, ok := model["created"].(float64); ok && cFloat > 0 {
		created = int64(cFloat)
	} else if cInt, ok := model["created"].(int); ok && cInt > 0 {
		created = int64(cInt)
	} else if info != nil && info.Created > 0 {
		created = info.Created
	} else {
		created = time.Now().Unix()
	}

	// Thinking / Reasoning capability
	thinking := false
	if info != nil && (info.Thinking != nil || info.ExplicitThinking) {
		thinking = true
	} else if model["thinking"] != nil {
		thinking = true
	} else if strings.Contains(rootLower, "-thinking") ||
		strings.Contains(rootLower, "-reasoning") ||
		strings.Contains(rootLower, "-high") ||
		strings.Contains(rootLower, "-medium") ||
		strings.Contains(rootLower, "-low") ||
		strings.HasPrefix(rootLower, "o1") ||
		strings.HasPrefix(rootLower, "o3") ||
		strings.HasPrefix(rootLower, "o4") ||
		strings.Contains(rootLower, "r1") {
		thinking = true
	}

	// Vision capability
	hasExplicitModalities := false
	vision := false
	checkModalities := func(mods []string) {
		if len(mods) > 0 {
			hasExplicitModalities = true
			for _, m := range mods {
				if strings.EqualFold(m, "image") || strings.EqualFold(m, "vision") {
					vision = true
					break
				}
			}
		}
	}
	if info != nil {
		checkModalities(info.SupportedInputModalities)
	}
	if !hasExplicitModalities {
		if inputMods, ok := model["supportedInputModalities"].([]string); ok {
			checkModalities(inputMods)
		} else if inputModsAny, ok := model["supportedInputModalities"].([]any); ok {
			if len(inputModsAny) > 0 {
				hasExplicitModalities = true
				for _, m := range inputModsAny {
					if str, ok := m.(string); ok && (strings.EqualFold(str, "image") || strings.EqualFold(str, "vision")) {
						vision = true
						break
					}
				}
			}
		}
	}
	if !vision && !hasExplicitModalities {
		if strings.Contains(rootLower, "vision") ||
			strings.Contains(rootLower, "image") ||
			strings.Contains(rootLower, "flash") ||
			strings.Contains(rootLower, "pro") ||
			strings.Contains(rootLower, "omni") ||
			strings.Contains(rootLower, "4o") ||
			strings.Contains(rootLower, "4.1") ||
			strings.Contains(rootLower, "gemini") ||
			strings.Contains(rootLower, "claude") ||
			strings.Contains(rootLower, "codex") ||
			strings.Contains(rootLower, "vl") {
			vision = true
		}
	}

	// Build capabilities
	trueVal := true
	caps := OpenAICapabilities{
		ToolCalling: &trueVal,
	}
	if thinking {
		caps.Thinking = &trueVal
		caps.SupportsThinking = &trueVal
		caps.Reasoning = &trueVal
	}
	if vision {
		caps.Vision = &trueVal
	}

	// Modalities
	inputModalities := []string{"text"}
	if vision {
		inputModalities = []string{"text", "image"}
	}
	outputModalities := []string{"text"}

	// Root-level thinking flags (only when true)
	var thinkingPtr, supportsThinkingPtr *bool
	if thinking {
		thinkingPtr = &trueVal
		supportsThinkingPtr = &trueVal
	}

	// Context length & token limits
	contextLength := 0
	if info != nil && info.ContextLength > 0 {
		contextLength = info.ContextLength
	} else if info != nil && info.MaxContextLength > 0 {
		contextLength = info.MaxContextLength
	} else if info != nil && info.InputTokenLimit > 0 {
		contextLength = info.InputTokenLimit
	} else if cl, ok := model["context_length"].(int); ok && cl > 0 {
		contextLength = cl
	} else if mcl, ok := model["max_context_length"].(int); ok && mcl > 0 {
		contextLength = mcl
	} else if itl, ok := model["inputTokenLimit"].(int); ok && itl > 0 {
		contextLength = itl
	} else if strings.Contains(rootLower, "gemini") {
		contextLength = 1048576
	} else if strings.Contains(rootLower, "claude") {
		contextLength = 200000
	} else if strings.Contains(rootLower, "deepseek") || strings.Contains(rootLower, "qwen") {
		contextLength = 65536
	}

	maxOutputTokens := 0
	if info != nil && info.MaxCompletionTokens > 0 {
		maxOutputTokens = info.MaxCompletionTokens
	} else if info != nil && info.OutputTokenLimit > 0 {
		maxOutputTokens = info.OutputTokenLimit
	} else if mot, ok := model["max_completion_tokens"].(int); ok && mot > 0 {
		maxOutputTokens = mot
	} else if otl, ok := model["outputTokenLimit"].(int); ok && otl > 0 {
		maxOutputTokens = otl
	} else if strings.Contains(rootLower, "gemini") || strings.Contains(rootLower, "claude") {
		maxOutputTokens = 65536
	} else if strings.HasPrefix(rootLower, "o1") || strings.HasPrefix(rootLower, "o3") || strings.HasPrefix(rootLower, "o4") {
		maxOutputTokens = 65536
	} else if strings.Contains(rootLower, "4o") {
		maxOutputTokens = 16384
	}

	var ctxLenPtr, maxInPtr, maxOutPtr *int
	if contextLength > 0 {
		ctxLenPtr = &contextLength
		maxInPtr = &contextLength
	}
	if maxOutputTokens > 0 {
		maxOutPtr = &maxOutputTokens
	}

	// Human-readable Display Name
	name := ""
	if dn, ok := model["display_name"].(string); ok && strings.TrimSpace(dn) != "" {
		name = strings.TrimSpace(dn)
	} else if info != nil && strings.TrimSpace(info.DisplayName) != "" {
		name = strings.TrimSpace(info.DisplayName)
	} else if n, ok := model["name"].(string); ok && strings.TrimSpace(n) != "" {
		name = strings.TrimSpace(n)
	} else if info != nil && strings.TrimSpace(info.Name) != "" {
		name = strings.TrimSpace(info.Name)
	} else if desc, ok := model["description"].(string); ok && strings.TrimSpace(desc) != "" {
		name = strings.TrimSpace(desc)
	} else if info != nil && strings.TrimSpace(info.Description) != "" {
		name = strings.TrimSpace(info.Description)
	}
	name = modelname.Resolve(id, root, name)
	// A raw upstream model id is not a human-readable label. XinuGate always
	// falls back to the auto-generated display name in that case.
	if strings.Contains(name, "/") || strings.Contains(name, ":") {
		name = modelname.Auto(root)
	}

	// Pricing estimation
	var pricing *OpenAIModelPricing
	isExplicitFree := usagehistory.IsFreeModelName(id) ||
		usagehistory.IsFreeModelName(root) ||
		usagehistory.IsFreeProvider(ownedBy)
	rate, hasRate := usagehistory.RateFor(id)
	if !hasRate {
		rate, hasRate = usagehistory.RateFor(root)
	}
	if hasRate && (rate.InputPerM > 0 || rate.OutputPerM > 0) && !isExplicitFree {
		cachedRate := rate.CacheReadPerM
		if cachedRate == 0 {
			cachedRate = rate.InputPerM * 0.1
		}
		cacheWriteRate := rate.CacheWritePerM
		if cacheWriteRate == 0 {
			cacheWriteRate = rate.InputPerM
		}
		pricing = &OpenAIModelPricing{
			Input:         rate.InputPerM,
			Output:        rate.OutputPerM,
			Cached:        cachedRate,
			Reasoning:     rate.OutputPerM,
			CacheCreation: cacheWriteRate,
		}
	} else if isExplicitFree {
		pricing = &OpenAIModelPricing{
			Input:         0,
			Output:        0,
			Cached:        0,
			Reasoning:     0,
			CacheCreation: 0,
		}
	}

	return OpenAIModelResponse{
		ID:               id,
		Object:           "model",
		Created:          created,
		OwnedBy:          ownedBy,
		Permission:       make([]any, 0),
		Root:             root,
		Parent:           nil,
		Capabilities:     caps,
		InputModalities:  inputModalities,
		OutputModalities: outputModalities,
		Thinking:         thinkingPtr,
		SupportsThinking: supportsThinkingPtr,
		ContextLength:    ctxLenPtr,
		MaxOutputTokens:  maxOutPtr,
		MaxInputTokens:   maxInPtr,
		Name:             name,
		Pricing:          pricing,
	}
}

// ChatCompletions handles the /v1/chat/completions endpoint.
// It determines whether the request is for a streaming or non-streaming response
// and calls the appropriate handler based on the model provider.
//
// Parameters:
//   - c: The Gin context containing the HTTP request and response

func (h *OpenAIAPIHandler) OpenAIModels(c *gin.Context) {
	if _, ok := c.Request.URL.Query()["client_version"]; ok {
		clientVersion := c.Query("client_version")
		body, errMarshal := codexmodels.MarshalCompact(h.codexClientModelsResponse(clientVersion))
		if errMarshal != nil {
			c.JSON(http.StatusInternalServerError, handlers.ErrorResponse{
				Error: handlers.ErrorDetail{
					Message: fmt.Sprintf("Failed to encode model list: %v", errMarshal),
					Type:    "server_error",
				},
			})
			return
		}
		h.WriteModelListResponse(c, h.HandlerType(), body)
		return
	}

	// Get all available models
	allModels := h.Models()

	// Filter to only include the 4 required fields: id, object, created, owned_by
	filteredModels := make([]OpenAIModelResponse, len(allModels))
	for i, model := range allModels {
		// XinuGate: rich OmniRoute-style projection with auto display names,
		// capabilities, modalities, context limits and pricing.
		filteredModels[i] = EnrichOpenAIModel(model)
	}

	h.WriteModelListResponse(c, h.HandlerType(), gin.H{
		"object": "list",
		"data":   filteredModels,
	})
}

// ChatCompletions handles the /v1/chat/completions endpoint.
// It determines whether the request is for a streaming or non-streaming response
// and calls the appropriate handler based on the model provider.
//
// Parameters:
//   - c: The Gin context containing the HTTP request and response
func (h *OpenAIAPIHandler) ChatCompletions(c *gin.Context) {
	rawJSON, err := handlers.ReadRequestBody(c)
	// If data retrieval fails, return a 400 Bad Request error.
	if err != nil {
		c.JSON(clienterror.HTTPStatusFromErrorOr(err, http.StatusBadRequest), handlers.ErrorResponse{
			Error: handlers.ErrorDetail{
				Message: fmt.Sprintf("Invalid request: %v", err),
				Type:    "invalid_request_error",
			},
		})
		return
	}

	// Check if the client requested a streaming response.
	streamResult := ojson.GetBytesNoCopy(rawJSON, "stream")
	stream := streamResult.Type == ojson.True

	// Some clients send OpenAI Responses-format payloads to /v1/chat/completions.
	// Convert them to Chat Completions so downstream translators preserve tool metadata.
	if shouldTreatAsResponsesFormat(rawJSON) {
		modelName := strings.Clone(ojson.GetBytesNoCopy(rawJSON, "model").String())
		rawJSON, _ = responsesconverter.ConvertOpenAIResponsesRequestToOpenAIChatCompletions(modelName, rawJSON, stream)
		stream = ojson.GetBytesNoCopy(rawJSON, "stream").Bool()
	}

	if stream {
		h.handleStreamingResponse(c, rawJSON)
	} else {
		h.handleNonStreamingResponse(c, rawJSON)
	}

}

// shouldTreatAsResponsesFormat detects OpenAI Responses-style payloads that are
// accidentally sent to the Chat Completions endpoint.
func shouldTreatAsResponsesFormat(rawJSON []byte) bool {
	var fieldsBuf [3]ojson.Result
	fields := ojson.GetManyBytesNoCopy(fieldsBuf[:0], rawJSON, "messages", "input", "instructions")
	if fields[0].Exists() {
		return false
	}
	return fields[1].Exists() || fields[2].Exists()
}

// Completions handles the /v1/completions endpoint.
// It determines whether the request is for a streaming or non-streaming response
// and calls the appropriate handler based on the model provider.
// This endpoint follows the OpenAI completions API specification.
//
// Parameters:
//   - c: The Gin context containing the HTTP request and response
func (h *OpenAIAPIHandler) Completions(c *gin.Context) {
	rawJSON, err := handlers.ReadRequestBody(c)
	// If data retrieval fails, return a 400 Bad Request error.
	if err != nil {
		c.JSON(clienterror.HTTPStatusFromErrorOr(err, http.StatusBadRequest), handlers.ErrorResponse{
			Error: handlers.ErrorDetail{
				Message: fmt.Sprintf("Invalid request: %v", err),
				Type:    "invalid_request_error",
			},
		})
		return
	}

	// Check if the client requested a streaming response.
	streamResult := ojson.GetBytesNoCopy(rawJSON, "stream")
	if streamResult.Type == ojson.True {
		h.handleCompletionsStreamingResponse(c, rawJSON)
	} else {
		h.handleCompletionsNonStreamingResponse(c, rawJSON)
	}

}

// convertCompletionsRequestToChatCompletions converts OpenAI completions API request to chat completions format.
// This allows the completions endpoint to use the existing chat completions infrastructure.
//
// Parameters:
//   - rawJSON: The raw JSON bytes of the completions request
//
// Returns:
//   - []byte: The converted chat completions request
func convertCompletionsRequestToChatCompletions(rawJSON []byte) []byte {
	root := util.ParseGJSONBytesNoCopy(rawJSON)

	// Extract prompt from completions request
	prompt := root.Get("prompt").String()
	if prompt == "" {
		prompt = "Complete this:"
	}

	// Create chat completions structure
	outDoc := ojson.NewDoc([]byte(`{"model":"","messages":[{"role":"user","content":""}]}`))

	// Set model
	if model := root.Get("model"); model.Exists() {
		_ = outDoc.Set("model", model.String())
	}

	// Set the prompt as user message content
	_ = outDoc.Set("messages.0.content", prompt)

	// Copy other parameters from completions to chat completions
	if maxTokens := root.Get("max_tokens"); maxTokens.Exists() {
		_ = outDoc.Set("max_tokens", maxTokens.Int())
	}

	if temperature := root.Get("temperature"); temperature.Exists() {
		_ = outDoc.Set("temperature", temperature.Float())
	}

	if topP := root.Get("top_p"); topP.Exists() {
		_ = outDoc.Set("top_p", topP.Float())
	}

	if frequencyPenalty := root.Get("frequency_penalty"); frequencyPenalty.Exists() {
		_ = outDoc.Set("frequency_penalty", frequencyPenalty.Float())
	}

	if presencePenalty := root.Get("presence_penalty"); presencePenalty.Exists() {
		_ = outDoc.Set("presence_penalty", presencePenalty.Float())
	}

	if stop := root.Get("stop"); stop.Exists() {
		_ = outDoc.SetRawBytes("stop", []byte(stop.Raw))
	}

	if stream := root.Get("stream"); stream.Exists() {
		_ = outDoc.Set("stream", stream.Bool())
	}

	if logprobs := root.Get("logprobs"); logprobs.Exists() {
		_ = outDoc.Set("logprobs", logprobs.Bool())
	}

	if topLogprobs := root.Get("top_logprobs"); topLogprobs.Exists() {
		_ = outDoc.Set("top_logprobs", topLogprobs.Int())
	}

	if echo := root.Get("echo"); echo.Exists() {
		_ = outDoc.Set("echo", echo.Bool())
	}

	return outDoc.Bytes()
}

// convertChatCompletionsResponseToCompletions converts chat completions API response back to completions format.
// This ensures the completions endpoint returns data in the expected format.
//
// Parameters:
//   - rawJSON: The raw JSON bytes of the chat completions response
//
// Returns:
//   - []byte: The converted completions response
func convertChatCompletionsResponseToCompletions(rawJSON []byte) []byte {
	root := util.ParseGJSONBytesNoCopy(rawJSON)

	// Base completions response structure
	outDoc := ojson.NewDoc([]byte(`{"id":"","object":"text_completion","created":0,"model":"","choices":[]}`))

	// Copy basic fields
	if id := root.Get("id"); id.Exists() {
		_ = outDoc.Set("id", id.String())
	}

	if created := root.Get("created"); created.Exists() {
		_ = outDoc.Set("created", created.Int())
	}

	if model := root.Get("model"); model.Exists() {
		_ = outDoc.Set("model", model.String())
	}

	if usage := root.Get("usage"); usage.Exists() {
		_ = outDoc.SetRawBytes("usage", []byte(usage.Raw))
	}

	// Convert choices from chat completions to completions format
	var choices []interface{}
	if chatChoices := root.Get("choices"); chatChoices.Exists() && chatChoices.IsArray() {
		chatChoices.ForEach(func(_, choice ojson.Result) bool {
			completionsChoice := map[string]interface{}{
				"index": choice.Get("index").Int(),
			}

			// Extract text content from message.content
			if message := choice.Get("message"); message.Exists() {
				if content := message.Get("content"); content.Exists() {
					completionsChoice["text"] = content.String()
				}
			} else if delta := choice.Get("delta"); delta.Exists() {
				// For streaming responses, use delta.content
				if content := delta.Get("content"); content.Exists() {
					completionsChoice["text"] = content.String()
				}
			}

			// Copy finish_reason
			if finishReason := choice.Get("finish_reason"); finishReason.Exists() {
				completionsChoice["finish_reason"] = finishReason.String()
			}

			// Copy logprobs if present
			if logprobs := choice.Get("logprobs"); logprobs.Exists() {
				completionsChoice["logprobs"] = logprobs.Value()
			}

			choices = append(choices, completionsChoice)
			return true
		})
	}

	if len(choices) > 0 {
		choicesJSON, _ := json.Marshal(choices)
		_ = outDoc.SetRawBytes("choices", choicesJSON)
	}

	return outDoc.Bytes()
}

// convertChatCompletionsStreamChunkToCompletions converts a streaming chat completions chunk to completions format.
// This handles the real-time conversion of streaming response chunks and filters out empty text responses.
//
// Parameters:
//   - chunkData: The raw JSON bytes of a single chat completions stream chunk
//
// Returns:
//   - []byte: The converted completions stream chunk, or nil if should be filtered out
func convertChatCompletionsStreamChunkToCompletions(chunkData []byte) []byte {
	root := util.ParseGJSONBytesNoCopy(chunkData)

	// Check if this chunk has any meaningful content
	hasContent := false
	hasUsage := root.Get("usage").Exists()
	if chatChoices := root.Get("choices"); chatChoices.Exists() && chatChoices.IsArray() {
		chatChoices.ForEach(func(_, choice ojson.Result) bool {
			// Check if delta has content or finish_reason
			if delta := choice.Get("delta"); delta.Exists() {
				if content := delta.Get("content"); content.Exists() && content.String() != "" {
					hasContent = true
					return false // Break out of forEach
				}
			}
			// Also check for finish_reason to ensure we don't skip final chunks
			if finishReason := choice.Get("finish_reason"); finishReason.Exists() && finishReason.String() != "" && finishReason.String() != "null" {
				hasContent = true
				return false // Break out of forEach
			}
			return true
		})
	}

	// If no meaningful content and no usage, return nil to indicate this chunk should be skipped
	if !hasContent && !hasUsage {
		return nil
	}

	// Base completions stream response structure
	outDoc := ojson.NewDoc([]byte(`{"id":"","object":"text_completion","created":0,"model":"","choices":[]}`))

	// Copy basic fields
	if id := root.Get("id"); id.Exists() {
		_ = outDoc.Set("id", id.String())
	}

	if created := root.Get("created"); created.Exists() {
		_ = outDoc.Set("created", created.Int())
	}

	if model := root.Get("model"); model.Exists() {
		_ = outDoc.Set("model", model.String())
	}

	// Convert choices from chat completions delta to completions format
	var choices []interface{}
	if chatChoices := root.Get("choices"); chatChoices.Exists() && chatChoices.IsArray() {
		chatChoices.ForEach(func(_, choice ojson.Result) bool {
			completionsChoice := map[string]interface{}{
				"index": choice.Get("index").Int(),
			}

			// Extract text content from delta.content
			if delta := choice.Get("delta"); delta.Exists() {
				if content := delta.Get("content"); content.Exists() && content.String() != "" {
					completionsChoice["text"] = content.String()
				} else {
					completionsChoice["text"] = ""
				}
			} else {
				completionsChoice["text"] = ""
			}

			// Copy finish_reason
			if finishReason := choice.Get("finish_reason"); finishReason.Exists() && finishReason.String() != "null" {
				completionsChoice["finish_reason"] = finishReason.String()
			}

			// Copy logprobs if present
			if logprobs := choice.Get("logprobs"); logprobs.Exists() {
				completionsChoice["logprobs"] = logprobs.Value()
			}

			choices = append(choices, completionsChoice)
			return true
		})
	}

	if len(choices) > 0 {
		choicesJSON, _ := json.Marshal(choices)
		_ = outDoc.SetRawBytes("choices", choicesJSON)
	}

	// Copy usage if present
	if usage := root.Get("usage"); usage.Exists() {
		_ = outDoc.SetRawBytes("usage", []byte(usage.Raw))
	}

	return outDoc.Bytes()
}

// handleNonStreamingResponse handles non-streaming chat completion responses
// for Gemini models. It selects a client from the pool, sends the request, and
// aggregates the response before sending it back to the client in OpenAI format.
//
// Parameters:
//   - c: The Gin context containing the HTTP request and response
//   - rawJSON: The raw JSON bytes of the OpenAI-compatible request
func (h *OpenAIAPIHandler) handleNonStreamingResponse(c *gin.Context, rawJSON []byte) {
	c.Header("Content-Type", "application/json")

	modelName := strings.Clone(ojson.GetBytesNoCopy(rawJSON, "model").String())
	cliCtx, cliCancel := h.GetContextWithCancel(h, c, context.Background())
	stopKeepAlive := h.StartNonStreamingKeepAlive(c, cliCtx)
	resp, upstreamHeaders, errMsg := h.ExecuteWithAuthManager(cliCtx, h.HandlerType(), modelName, rawJSON, h.GetAlt(c))
	stopKeepAlive()
	if errMsg != nil {
		h.WriteErrorResponse(c, errMsg)
		cliCancel(errMsg.Error)
		return
	}
	handlers.WriteUpstreamHeaders(c.Writer.Header(), upstreamHeaders)
	_, _ = c.Writer.Write(resp)
	cliCancel()
}

// handleStreamingResponse handles streaming responses for Gemini models.
// It establishes a streaming connection with the backend service and forwards
// the response chunks to the client in real-time using Server-Sent Events.
//
// Parameters:
//   - c: The Gin context containing the HTTP request and response
//   - rawJSON: The raw JSON bytes of the OpenAI-compatible request
func (h *OpenAIAPIHandler) handleStreamingResponse(c *gin.Context, rawJSON []byte) {
	// Get the http.Flusher interface to manually flush the response.
	flusher, ok := c.Writer.(http.Flusher)
	if !ok {
		c.JSON(http.StatusInternalServerError, handlers.ErrorResponse{
			Error: handlers.ErrorDetail{
				Message: "Streaming not supported",
				Type:    "server_error",
			},
		})
		return
	}

	modelName := strings.Clone(ojson.GetBytesNoCopy(rawJSON, "model").String())
	cliCtx, cliCancel := h.GetContextWithCancel(h, c, context.Background())
	setSSEHeaders := func() {
		c.Header("Content-Type", "text/event-stream")
		c.Header("Cache-Control", "no-cache")
		c.Header("Connection", "keep-alive")
		c.Header("Access-Control-Allow-Origin", "*")
	}
	var upstreamHeaders http.Header
	committed := false
	commitSSE := func() {
		if committed {
			return
		}
		setSSEHeaders()
		handlers.WriteUpstreamHeaders(c.Writer.Header(), upstreamHeaders)
		committed = true
	}
	writeKeepAlive := func() bool {
		commitSSE()
		_, _ = c.Writer.Write([]byte(": keep-alive\n\n"))
		flusher.Flush()
		return true
	}
	keepAliveC, stopKeepAlive := handlers.NewPreFirstTokenKeepAliveTicker(h.CurrentConfig())
	defer stopKeepAlive()

	dataChan, resolvedHeaders, errChan, okBootstrap := h.ExecuteStreamWithPreFTKeepAlive(
		c, cliCtx, func(err error) { cliCancel(err) }, h.HandlerType(), modelName, rawJSON, h.GetAlt(c), keepAliveC, writeKeepAlive,
	)
	if !okBootstrap {
		return
	}
	upstreamHeaders = resolvedHeaders
	waitKeepAliveC, canWriteWaitKeepAlive, stopWaitKeepAlive := h.StartContinuityWaitKeepAliveForPeek(c, keepAliveC)
	defer stopWaitKeepAlive()

	// Peek at the first chunk to determine success or failure before setting headers
	for {
		select {
		case <-c.Request.Context().Done():
			cliCancel(c.Request.Context().Err())
			return
		case errMsg, ok := <-errChan:
			if !ok {
				// Err channel closed cleanly; wait for data channel.
				errChan = nil
				continue
			}
			if committed {
				stopKeepAlive()
				stopWaitKeepAlive()
				pendingErrors := make(chan *interfaces.ErrorMessage, 1)
				pendingErrors <- errMsg
				close(pendingErrors)
				h.handleStreamResult(c, flusher, func(err error) { cliCancel(err) }, make(chan []byte), pendingErrors, false)
				return
			}
			// Upstream failed immediately. Return proper error status and JSON.
			h.WriteErrorResponse(c, errMsg)
			if errMsg != nil {
				cliCancel(errMsg.Error)
			} else {
				cliCancel(nil)
			}
			return
		case chunk, ok := <-dataChan:
			if !ok {
				stopKeepAlive()
				stopWaitKeepAlive()
				if errMsg, hasPendingError := handlers.PendingStreamError(errChan); hasPendingError {
					if committed {
						pendingErrors := make(chan *interfaces.ErrorMessage, 1)
						pendingErrors <- errMsg
						close(pendingErrors)
						h.handleStreamResult(c, flusher, func(err error) { cliCancel(err) }, make(chan []byte), pendingErrors, false)
						return
					}
					h.WriteErrorResponse(c, errMsg)
					if errMsg != nil {
						cliCancel(errMsg.Error)
					} else {
						cliCancel(nil)
					}
					return
				}
				// Stream closed without data? Send DONE or just headers.
				commitSSE()
				_, _ = fmt.Fprintf(c.Writer, "data: [DONE]\n\n")
				flusher.Flush()
				cliCancel(nil)
				return
			}

			// Success! Commit to streaming headers.
			stopKeepAlive()
			stopWaitKeepAlive()
			commitSSE()

			termErr := chunkTerminalError(chunk)
			if termErr != nil {
				h.LoggingAPIResponseError(c, termErr)
			}
			initialHasFinishReason := termErr != nil || chunkHasFinishReason(chunk)
			_, _ = fmt.Fprintf(c.Writer, "data: %s\n\n", string(chunk))
			flusher.Flush()
			if termErr != nil {
				cliCancel(termErr.Error)
				return
			}

			// Continue streaming the rest
			h.handleStreamResult(c, flusher, func(err error) { cliCancel(err) }, dataChan, errChan, initialHasFinishReason)
			return
		case <-waitKeepAliveC:
			if canWriteWaitKeepAlive() && !writeKeepAlive() {
				return
			}
		case <-keepAliveC:
			if !writeKeepAlive() {
				return
			}
		}
	}
}

// handleCompletionsNonStreamingResponse handles non-streaming completions responses.
// It converts completions request to chat completions format, sends to backend,
// then converts the response back to completions format before sending to client.
//
// Parameters:
//   - c: The Gin context containing the HTTP request and response
//   - rawJSON: The raw JSON bytes of the OpenAI-compatible completions request
func (h *OpenAIAPIHandler) handleCompletionsNonStreamingResponse(c *gin.Context, rawJSON []byte) {
	c.Header("Content-Type", "application/json")

	// Convert completions request to chat completions format
	chatCompletionsJSON := convertCompletionsRequestToChatCompletions(rawJSON)

	modelName := strings.Clone(ojson.GetBytesNoCopy(chatCompletionsJSON, "model").String())
	cliCtx, cliCancel := h.GetContextWithCancel(h, c, context.Background())
	stopKeepAlive := h.StartNonStreamingKeepAlive(c, cliCtx)
	resp, upstreamHeaders, errMsg := h.ExecuteWithAuthManager(cliCtx, h.HandlerType(), modelName, chatCompletionsJSON, "")
	stopKeepAlive()
	if errMsg != nil {
		h.WriteErrorResponse(c, errMsg)
		cliCancel(errMsg.Error)
		return
	}
	handlers.WriteUpstreamHeaders(c.Writer.Header(), upstreamHeaders)
	completionsResp := convertChatCompletionsResponseToCompletions(resp)
	_, _ = c.Writer.Write(completionsResp)
	cliCancel()
}

// handleCompletionsStreamingResponse handles streaming completions responses.
// It converts completions request to chat completions format, streams from backend,
// then converts each response chunk back to completions format before sending to client.
//
// Parameters:
//   - c: The Gin context containing the HTTP request and response
//   - rawJSON: The raw JSON bytes of the OpenAI-compatible completions request
func (h *OpenAIAPIHandler) handleCompletionsStreamingResponse(c *gin.Context, rawJSON []byte) {
	// Get the http.Flusher interface to manually flush the response.
	flusher, ok := c.Writer.(http.Flusher)
	if !ok {
		c.JSON(http.StatusInternalServerError, handlers.ErrorResponse{
			Error: handlers.ErrorDetail{
				Message: "Streaming not supported",
				Type:    "server_error",
			},
		})
		return
	}

	// Convert completions request to chat completions format
	chatCompletionsJSON := convertCompletionsRequestToChatCompletions(rawJSON)

	modelName := strings.Clone(ojson.GetBytesNoCopy(chatCompletionsJSON, "model").String())
	cliCtx, cliCancel := h.GetContextWithCancel(h, c, context.Background())
	setSSEHeaders := func() {
		c.Header("Content-Type", "text/event-stream")
		c.Header("Cache-Control", "no-cache")
		c.Header("Connection", "keep-alive")
		c.Header("Access-Control-Allow-Origin", "*")
	}
	var upstreamHeaders http.Header
	committed := false
	commitSSE := func() {
		if committed {
			return
		}
		setSSEHeaders()
		handlers.WriteUpstreamHeaders(c.Writer.Header(), upstreamHeaders)
		committed = true
	}
	writeKeepAlive := func() bool {
		commitSSE()
		_, _ = c.Writer.Write([]byte(": keep-alive\n\n"))
		flusher.Flush()
		return true
	}
	keepAliveC, stopKeepAlive := handlers.NewPreFirstTokenKeepAliveTicker(h.CurrentConfig())
	defer stopKeepAlive()

	dataChan, resolvedHeaders, errChan, okBootstrap := h.ExecuteStreamWithPreFTKeepAlive(
		c, cliCtx, func(err error) { cliCancel(err) }, h.HandlerType(), modelName, chatCompletionsJSON, "", keepAliveC, writeKeepAlive,
	)
	if !okBootstrap {
		return
	}
	upstreamHeaders = resolvedHeaders
	waitKeepAliveC, canWriteWaitKeepAlive, stopWaitKeepAlive := h.StartContinuityWaitKeepAliveForPeek(c, keepAliveC)
	defer stopWaitKeepAlive()

	// Peek at the first chunk
	for {
		select {
		case <-c.Request.Context().Done():
			cliCancel(c.Request.Context().Err())
			return
		case errMsg, ok := <-errChan:
			if !ok {
				// Err channel closed cleanly; wait for data channel.
				errChan = nil
				continue
			}
			if committed {
				stopKeepAlive()
				stopWaitKeepAlive()
				pendingErrors := make(chan *interfaces.ErrorMessage, 1)
				pendingErrors <- errMsg
				close(pendingErrors)
				h.handleStreamResult(c, flusher, func(err error) { cliCancel(err) }, make(chan []byte), pendingErrors, false)
				return
			}
			h.WriteErrorResponse(c, errMsg)
			if errMsg != nil {
				cliCancel(errMsg.Error)
			} else {
				cliCancel(nil)
			}
			return
		case chunk, ok := <-dataChan:
			if !ok {
				stopKeepAlive()
				stopWaitKeepAlive()
				if errMsg, hasPendingError := handlers.PendingStreamError(errChan); hasPendingError {
					if committed {
						pendingErrors := make(chan *interfaces.ErrorMessage, 1)
						pendingErrors <- errMsg
						close(pendingErrors)
						h.handleStreamResult(c, flusher, func(err error) { cliCancel(err) }, make(chan []byte), pendingErrors, false)
						return
					}
					h.WriteErrorResponse(c, errMsg)
					if errMsg != nil {
						cliCancel(errMsg.Error)
					} else {
						cliCancel(nil)
					}
					return
				}
				commitSSE()
				_, _ = fmt.Fprintf(c.Writer, "data: [DONE]\n\n")
				flusher.Flush()
				cliCancel(nil)
				return
			}

			// Success! Set headers.
			stopKeepAlive()
			stopWaitKeepAlive()
			commitSSE()

			if termErr := chunkTerminalError(chunk); termErr != nil {
				h.LoggingAPIResponseError(c, termErr)
				_, _ = fmt.Fprintf(c.Writer, "data: %s\n\n", string(chunk))
				flusher.Flush()
				cliCancel(termErr.Error)
				return
			}

			// Write the first chunk
			converted := convertChatCompletionsStreamChunkToCompletions(chunk)
			var initialHasFinishReason bool
			if converted != nil {
				initialHasFinishReason = chunkHasFinishReason(converted)
				_, _ = fmt.Fprintf(c.Writer, "data: %s\n\n", string(converted))
				flusher.Flush()
			}

			done := make(chan struct{})
			var doneOnce sync.Once
			stop := func() { doneOnce.Do(func() { close(done) }) }

			convertedChan := make(chan []byte)
			go func() {
				defer close(convertedChan)
				for {
					select {
					case <-done:
						return
					case chunk, ok := <-dataChan:
						if !ok {
							return
						}
						converted := convertChatCompletionsStreamChunkToCompletions(chunk)
						if converted == nil {
							continue
						}
						select {
						case <-done:
							return
						case convertedChan <- converted:
						}
					}
				}
			}()

			h.handleStreamResult(c, flusher, func(err error) {
				stop()
				cliCancel(err)
			}, convertedChan, errChan, initialHasFinishReason)
			return
		case <-waitKeepAliveC:
			if canWriteWaitKeepAlive() && !writeKeepAlive() {
				return
			}
		case <-keepAliveC:
			if !writeKeepAlive() {
				return
			}
		}
	}
}
func chunkTerminalError(chunk []byte) *interfaces.ErrorMessage {
	chunk = bytes.TrimSpace(chunk)
	if bytes.HasPrefix(chunk, []byte("data:")) {
		chunk = bytes.TrimSpace(chunk[5:])
	}
	var fieldsBuf [2]ojson.Result
	fields := ojson.GetManyBytesNoCopy(fieldsBuf[:0], chunk, "choices", "error")
	if fields[0].Exists() || !fields[1].IsObject() {
		return nil
	}
	msg := fields[1].Get("message").String()
	if msg == "" {
		msg = string(chunk)
	}
	return &interfaces.ErrorMessage{
		StatusCode: http.StatusBadRequest,
		Error:      fmt.Errorf("%s", msg),
	}
}

func chunkHasFinishReason(chunk []byte) bool {
	chunk = bytes.TrimSpace(chunk)
	if bytes.HasPrefix(chunk, []byte("data:")) {
		chunk = bytes.TrimSpace(chunk[5:])
	}
	if chunkTerminalError(chunk) != nil {
		return true
	}
	for _, choice := range ojson.GetBytesNoCopy(chunk, "choices").Array() {
		if reason := choice.Get("finish_reason"); reason.Exists() && reason.Type != ojson.Null && reason.String() != "" {
			return true
		}
	}
	return false
}

func (h *OpenAIAPIHandler) handleStreamResult(c *gin.Context, flusher http.Flusher, cancel func(error), data <-chan []byte, errs <-chan *interfaces.ErrorMessage, initialHasFinishReason bool) {
	sawFinishReason := initialHasFinishReason
	loggedTerminalErr := false
	var terminalChunkErr *interfaces.ErrorMessage
	h.ForwardStream(c, flusher, cancel, data, errs, handlers.StreamForwardOptions{
		WriteChunk: func(chunk []byte) {
			if termErr := chunkTerminalError(chunk); termErr != nil {
				terminalChunkErr = termErr
				sawFinishReason = true
				if !loggedTerminalErr {
					h.LoggingAPIResponseError(c, termErr)
					loggedTerminalErr = true
				}
			} else if !sawFinishReason && chunkHasFinishReason(chunk) {
				sawFinishReason = true
			}
			_, _ = fmt.Fprintf(c.Writer, "data: %s\n\n", string(chunk))
		},
		ChunkError: func() *interfaces.ErrorMessage {
			if terminalChunkErr != nil && !loggedTerminalErr {
				h.LoggingAPIResponseError(c, terminalChunkErr)
				loggedTerminalErr = true
			}
			return terminalChunkErr
		},
		WriteTerminalError: func(errMsg *interfaces.ErrorMessage) {
			if errMsg == nil {
				return
			}
			if !loggedTerminalErr {
				h.LoggingAPIResponseError(c, errMsg)
				loggedTerminalErr = true
			}
			if terminalChunkErr != nil {
				return
			}
			status := http.StatusInternalServerError
			if errMsg.StatusCode > 0 {
				status = errMsg.StatusCode
			}
			errText := http.StatusText(status)
			if errMsg.Error != nil && errMsg.Error.Error() != "" {
				errText = errMsg.Error.Error()
			}
			body := handlers.BuildErrorResponseBody(status, errText)
			_, _ = fmt.Fprintf(c.Writer, "data: %s\n\n", string(body))
		},
		CloseError: func() *interfaces.ErrorMessage {
			if sawFinishReason {
				return nil
			}
			return &interfaces.ErrorMessage{
				StatusCode: http.StatusBadGateway,
				Error:      fmt.Errorf("upstream stream closed before any chunk carried finish_reason"),
			}
		},
		WriteDone: func() {
			_, _ = fmt.Fprint(c.Writer, "data: [DONE]\n\n")
		},
	})
}
