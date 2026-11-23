package translator

import (
	_ "xinugate/internal/translator/claude/gemini"
	_ "xinugate/internal/translator/claude/interactions"
	_ "xinugate/internal/translator/claude/openai/chat-completions"
	_ "xinugate/internal/translator/claude/openai/responses"

	_ "xinugate/internal/translator/codex/claude"
	_ "xinugate/internal/translator/codex/gemini"
	_ "xinugate/internal/translator/codex/interactions"
	_ "xinugate/internal/translator/codex/openai/chat-completions"
	_ "xinugate/internal/translator/codex/openai/responses"

	_ "xinugate/internal/translator/gemini/claude"
	_ "xinugate/internal/translator/gemini/gemini"
	_ "xinugate/internal/translator/gemini/interactions"
	_ "xinugate/internal/translator/gemini/openai/chat-completions"
	_ "xinugate/internal/translator/gemini/openai/responses"

	_ "xinugate/internal/translator/interactions/claude"

	_ "xinugate/internal/translator/openai/claude"
	_ "xinugate/internal/translator/openai/gemini"
	_ "xinugate/internal/translator/openai/interactions/chat-completions"
	_ "xinugate/internal/translator/openai/interactions/responses"
	_ "xinugate/internal/translator/openai/openai/chat-completions"
	_ "xinugate/internal/translator/openai/openai/responses"

	_ "xinugate/internal/translator/antigravity/claude"
	_ "xinugate/internal/translator/antigravity/gemini"
	_ "xinugate/internal/translator/antigravity/interactions"
	_ "xinugate/internal/translator/antigravity/openai/chat-completions"
	_ "xinugate/internal/translator/antigravity/openai/responses"
)
