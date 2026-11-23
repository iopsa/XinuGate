package responses

import (
	. "xinugate/internal/constant"
	"xinugate/internal/interfaces"
	"xinugate/internal/translator/translator"
)

func init() {
	translator.Register(
		OpenaiResponse,
		Interactions,
		ConvertOpenAIResponsesRequestToInteractions,
		interfaces.TranslateResponse{
			Stream:    ConvertInteractionsResponseToOpenAIResponses,
			NonStream: ConvertInteractionsResponseToOpenAIResponsesNonStream,
		},
	)
	translator.Register(
		Interactions,
		OpenaiResponse,
		ConvertInteractionsRequestToOpenAIResponses,
		interfaces.TranslateResponse{
			Stream:    ConvertOpenAIResponsesResponseToInteractions,
			NonStream: ConvertOpenAIResponsesResponseToInteractionsNonStream,
		},
	)
}
