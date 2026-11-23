package helps

import (
	"strings"

	"xinugate/internal/util"
	sdktranslator "xinugate/sdk/translator"
	xinugateexecutor "xinugate/sdk/xinugate/executor"
)

// IsNativeCodexRequest checks the client dialect for use inside Codex executors.
func IsNativeCodexRequest(body []byte, opts xinugateexecutor.Options) bool {
	for _, format := range []sdktranslator.Format{opts.SourceFormat, xinugateexecutor.ResponseFormatOrSource(opts)} {
		name := strings.TrimSpace(format.String())
		if !strings.EqualFold(name, sdktranslator.FormatCodex.String()) && !strings.EqualFold(name, sdktranslator.FormatOpenAIResponse.String()) {
			return false
		}
	}
	return util.IsCodexResponsesLiteRequest(body, opts.Headers)
}
