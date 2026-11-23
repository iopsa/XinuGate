package auth_test

import (
	"net/http"
	"testing"

	xinugateauth "xinugate/sdk/xinugate/auth"
)

func TestErrorLegacyUnkeyedLiteralCompatibility(t *testing.T) {
	err := xinugateauth.Error{"code", "message", false, http.StatusRequestTimeout, nil}

	if err.Code != "code" || err.Message != "message" || err.Retryable || err.HTTPStatus != http.StatusRequestTimeout {
		t.Fatalf("unexpected error fields: %#v", err)
	}
}
