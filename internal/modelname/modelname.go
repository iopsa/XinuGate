// Package modelname derives readable display names from raw model identifiers.
//
// The gateway keeps upstream model IDs unchanged for routing, but clients and
// the management UI show a human-friendly label. Automatic labels are derived
// deterministically from the identifier; an explicitly configured label always
// takes precedence over the generated one.
package modelname

import (
	"regexp"
	"strings"
)

var (
	familyVersionPattern = regexp.MustCompile(`^(qwen|kimi|glm|grok|llama|minimax|ernie|gemma|phi|mistral|falcon|longcat|beam|solar|seed|tao|stepfun|step|spark|dbrx|command|aya|nemotron)(\d+(?:\.\d+)*)$`)
	oSeriesPattern       = regexp.MustCompile(`^o(\d+(?:\.\d+)*)$`)
	versionPrefixPattern = regexp.MustCompile(`^v(\d+(?:\.\d+)*)$`)
	sizeTokenPattern     = regexp.MustCompile(`^\d+[bBmM]$`)
	hexHashPattern       = regexp.MustCompile(`^[0-9a-f]{4,}$`)
)

// displayWords maps lower-case tokens to their preferred written form.
var displayWords = map[string]string{
	"claude":      "Claude",
	"codex":       "Codex",
	"gpt":         "GPT",
	"gemini":      "Gemini",
	"grok":        "Grok",
	"qwen":        "Qwen",
	"kimi":        "Kimi",
	"glm":         "GLM",
	"deepseek":    "DeepSeek",
	"minimax":     "MiniMax",
	"longcat":     "Longcat",
	"beam":        "Beam",
	"solar":       "Solar",
	"muse":        "Muse",
	"devin":       "Devin",
	"llama":       "Llama",
	"mistral":     "Mistral",
	"gemma":       "Gemma",
	"phi":         "Phi",
	"falcon":      "Falcon",
	"ernie":       "ERNIE",
	"hunyuan":     "Hunyuan",
	"spark":       "Spark",
	"seed":        "Seed",
	"tao":         "Tao",
	"opus":        "Opus",
	"sonnet":      "Sonnet",
	"haiku":       "Haiku",
	"fable":       "Fable",
	"astra":       "Astra",
	"swe":         "SWE",
	"stepfun":     "StepFun",
	"moonshot":    "Moonshot",
	"opencode":    "OpenCode",
	"opencodezen": "OpenCode Zen",
	"step":        "Step",
	"dbrx":        "DBRX",
	"command":     "Command",
	"nemotron":    "Nemotron",
	"codestral":   "Codestral",
	"mixtral":     "Mixtral",
	"pixtral":     "Pixtral",
}

// noiseWords are identifier tokens that carry no meaning for a display label.
var noiseWords = map[string]struct{}{
	"free":         {},
	"latest":       {},
	"preview":      {},
	"experimental": {},
	"exp":          {},
	"nightly":      {},
	"stable":       {},
	"release":      {},
	"rc":           {},
	"test":         {},
	"tmp":          {},
	"temp":         {},
	"dedup":        {},
	"copy":         {},
	"demo":         {},
	"internal":     {},
}

// Resolve returns a human-readable display name for id.
//
// root is the identifier without its vendor prefix (the part after the last
// slash). current is an optional label supplied by the upstream provider or by
// configuration; when it is empty or merely repeats the raw identifier, an
// automatic label is derived from the model name instead.
func Resolve(id, root, current string) string {
	id = strings.TrimSpace(id)
	root = strings.TrimSpace(root)
	current = strings.TrimSpace(current)
	if root == "" {
		root = Root(id)
	}
	if current != "" && !strings.EqualFold(current, id) && !strings.EqualFold(current, root) {
		return withThinkingLevelSuffix(root, current)
	}
	return Auto(root)
}

// Root strips the vendor prefix from a model identifier, returning the part
// after the last slash.
func Root(raw string) string {
	raw = strings.TrimSpace(raw)
	if idx := strings.LastIndex(raw, "/"); idx >= 0 && idx+1 < len(raw) {
		raw = raw[idx+1:]
	}
	return strings.TrimSpace(raw)
}

// Auto derives a readable label from a raw model identifier.
func Auto(raw string) string {
	root := Root(raw)
	if root == "" {
		return strings.TrimSpace(raw)
	}
	if label, ok := legacyLabel(root); ok {
		return label
	}
	words := splitWords(root)
	if len(words) == 0 {
		return root
	}
	return renderWords(words)
}

// legacyLabel preserves the long-standing display names for well-known model
// families so existing catalogs keep their exact wording.
func legacyLabel(root string) (string, bool) {
	lower := strings.ToLower(root)
	switch {
	case strings.HasPrefix(lower, "gemini-3.7-flash-high"):
		return "Gemini 3.7 Flash (High)", true
	case strings.HasPrefix(lower, "gemini-3.7-flash-medium"):
		return "Gemini 3.7 Flash (Medium)", true
	case strings.HasPrefix(lower, "gemini-3.7-flash-low"):
		return "Gemini 3.7 Flash (Low)", true
	case strings.HasPrefix(lower, "gemini-3.5-flash-lite"):
		return "Gemini 3.5 Flash Lite", true
	case strings.HasPrefix(lower, "gemini-3.5-flash"):
		return "Gemini 3.5 Flash", true
	case strings.HasPrefix(lower, "gemini-3-flash"):
		return "Gemini 3 Flash", true
	case strings.HasPrefix(lower, "gemini-2.5-pro"):
		return "Gemini 2.5 Pro", true
	case strings.HasPrefix(lower, "gemini-2.5-flash"):
		return "Gemini 2.5 Flash", true
	case strings.HasPrefix(lower, "claude-opus-4-8"):
		return "Claude Opus 4.8", true
	case strings.HasPrefix(lower, "claude-sonnet-4-6-thinking"):
		return "Claude Sonnet 4.6 (Thinking)", true
	case strings.HasPrefix(lower, "claude-sonnet-4-6"):
		return "Claude Sonnet 4.6", true
	case strings.HasPrefix(lower, "gpt-4o-mini"):
		return "GPT-4o Mini", true
	case strings.HasPrefix(lower, "gpt-4o"):
		return "GPT-4o", true
	case strings.HasPrefix(lower, "o3-mini"):
		return "o3-mini", true
	case strings.HasPrefix(lower, "o1-mini"):
		return "o1-mini", true
	case strings.HasPrefix(lower, "o1"):
		return "o1", true
	case lower == "kimi-k3":
		return "Kimi K3", true
	}
	return "", false
}

// withThinkingLevelSuffix appends the reasoning effort to a provider label that
// does not mention it, matching the historical behavior for -high/-medium/-low
// model suffixes.
func withThinkingLevelSuffix(root, current string) string {
	lower := strings.ToLower(strings.TrimSpace(root))
	switch {
	case strings.HasSuffix(lower, "-high") && !strings.Contains(current, "High"):
		return current + " (High)"
	case strings.HasSuffix(lower, "-medium") && !strings.Contains(current, "Medium"):
		return current + " (Medium)"
	case strings.HasSuffix(lower, "-low") && !strings.Contains(current, "Low"):
		return current + " (Low)"
	}
	return current
}

func splitWords(raw string) []string {
	lower := strings.ToLower(raw)
	for _, marker := range []string{":free", "-free", "_free", ".free", "/free"} {
		if strings.HasSuffix(lower, marker) {
			raw = raw[:len(raw)-len(marker)]
			break
		}
	}

	runes := []rune(raw)
	var b strings.Builder
	var words []string
	write := func(r rune) { b.WriteRune(r) }
	emit := func() {
		if strings.TrimSpace(b.String()) != "" {
			words = append(words, strings.TrimSpace(b.String()))
		}
		b.Reset()
	}

	for i, r := range runes {
		switch {
		case r == '-' || r == '_' || r == ' ' || r == '\t' || r == '+' || r == '@' || r == ':' || r == '/':
			emit()
		case r == '.':
			prevDigit := i > 0 && isDigit(runes[i-1])
			nextDigit := i+1 < len(runes) && isDigit(runes[i+1])
			if prevDigit && nextDigit {
				write(r)
			} else {
				emit()
			}
		case r >= 'A' && r <= 'Z':
			if i > 0 && (isLower(runes[i-1]) || isDigit(runes[i-1])) {
				emit()
			}
			write(r)
		default:
			write(r)
		}
	}
	emit()

	out := make([]string, 0, len(words))
	for _, word := range words {
		lowerWord := strings.ToLower(word)
		if isNoiseWord(lowerWord) {
			continue
		}
		out = append(out, lowerWord)
	}
	return out
}

func isNoiseWord(word string) bool {
	if word == "" {
		return true
	}
	if _, ok := noiseWords[word]; ok {
		return true
	}
	if sizeTokenPattern.MatchString(word) {
		return true
	}
	if hexHashPattern.MatchString(word) && strings.ContainsAny(word, "0123456789") {
		return true
	}
	if isPureDigits(word) && len(word) >= 4 {
		return true
	}
	return false
}

func renderWords(words []string) string {
	out := make([]string, 0, len(words))
	for _, word := range words {
		if match := familyVersionPattern.FindStringSubmatch(word); match != nil {
			out = append(out, displayWords[match[1]], match[2])
			continue
		}
		if match := oSeriesPattern.FindStringSubmatch(word); match != nil {
			out = append(out, "o"+match[1])
			continue
		}
		if match := versionPrefixPattern.FindStringSubmatch(word); match != nil {
			out = append(out, match[1])
			continue
		}
		if display, ok := displayWords[word]; ok {
			out = append(out, display)
			continue
		}
		out = append(out, title(word))
	}
	if len(out) == 0 {
		return ""
	}
	return strings.Join(out, " ")
}

func title(word string) string {
	if word == "" {
		return ""
	}
	runes := []rune(word)
	if runes[0] >= 'a' && runes[0] <= 'z' {
		runes[0] -= 'a' - 'A'
	}
	return string(runes)
}

func isDigit(r rune) bool { return r >= '0' && r <= '9' }

func isLower(r rune) bool { return r >= 'a' && r <= 'z' }

func isPureDigits(word string) bool {
	if word == "" {
		return false
	}
	for _, r := range word {
		if !isDigit(r) {
			return false
		}
	}
	return true
}
