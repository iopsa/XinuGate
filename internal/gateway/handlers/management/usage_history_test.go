package management

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/MoeForge/moego/json"
	"github.com/gin-gonic/gin"
	"xinugate/internal/usagehistory"
)

func withManagementUsageHistory(t *testing.T) *usagehistory.Store {
	t.Helper()
	previous := usagehistory.Global()
	store := usagehistory.NewStore(filepath.Join(t.TempDir(), "usage-history.json"), 0)
	usagehistory.SetGlobal(store)
	t.Cleanup(func() {
		usagehistory.SetGlobal(previous)
		if errClose := store.Close(); errClose != nil {
			t.Errorf("close usage history store: %v", errClose)
		}
	})
	return store
}

func getUsageHistory(t *testing.T) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	ginCtx, _ := gin.CreateTestContext(rec)
	ginCtx.Request = httptest.NewRequest(http.MethodGet, "/v0/management/usage-history", nil)
	(&Handler{}).GetUsageHistory(ginCtx)
	return rec
}

func deleteUsageHistory(t *testing.T) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	ginCtx, _ := gin.CreateTestContext(rec)
	ginCtx.Request = httptest.NewRequest(http.MethodDelete, "/v0/management/usage-history", nil)
	(&Handler{}).DeleteUsageHistory(ginCtx)
	return rec
}

func decodeUsageHistory(t *testing.T, rec *httptest.ResponseRecorder) usageHistoryResponse {
	t.Helper()
	var payload usageHistoryResponse
	if errUnmarshal := json.Unmarshal(rec.Body.Bytes(), &payload); errUnmarshal != nil {
		t.Fatalf("unmarshal usage history: %v; body=%s", errUnmarshal, rec.Body.String())
	}
	return payload
}

func TestGetUsageHistoryDisabledReturnsEmptyArrays(t *testing.T) {
	previous := usagehistory.Global()
	usagehistory.SetGlobal(nil)
	t.Cleanup(func() { usagehistory.SetGlobal(previous) })

	rec := getUsageHistory(t)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d body=%s", rec.Code, http.StatusOK, rec.Body.String())
	}
	payload := decodeUsageHistory(t, rec)
	if payload.Enabled || len(payload.ByModel) != 0 || len(payload.Timeline) != 0 {
		t.Fatalf("disabled payload = %+v, want enabled=false with empty arrays", payload)
	}
	if payload.ByModel == nil || payload.Timeline == nil {
		t.Fatalf("arrays must serialize as [] not null: %s", rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"by_model":[]`) || !strings.Contains(rec.Body.String(), `"timeline":[]`) {
		t.Fatalf("expected empty JSON arrays, got %s", rec.Body.String())
	}
}

func TestGetUsageHistoryAggregatesByModelAndHour(t *testing.T) {
	store := withManagementUsageHistory(t)
	hour := time.Now().UTC().Truncate(time.Hour)
	store.Add(usagehistory.Sample{
		Timestamp: hour, Provider: "openai-compatibility", Model: "model-a",
		UncachedInput: 10, OutputTokens: 5, TotalTokens: 15,
	})
	store.Add(usagehistory.Sample{
		Timestamp: hour, Provider: "openai-compatibility", Model: "model-a",
		Failed: true,
	})
	store.Add(usagehistory.Sample{
		Timestamp: hour, Provider: "openai-compatibility", Model: "model-b",
		UncachedInput: 20, OutputTokens: 10, TotalTokens: 30,
	})
	store.Add(usagehistory.Sample{
		Timestamp: hour.Add(time.Hour), Provider: "claude", Model: "model-c",
		TotalTokens: 100,
	})

	rec := getUsageHistory(t)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d body=%s", rec.Code, http.StatusOK, rec.Body.String())
	}
	payload := decodeUsageHistory(t, rec)
	if !payload.Enabled {
		t.Fatal("enabled = false, want true when store is configured")
	}
	wantTotals := usageHistoryTotals{Requests: 4, Failed: 1, InputTokens: 30, OutputTokens: 15, TotalTokens: 145}
	if payload.Totals != wantTotals {
		t.Fatalf("totals = %+v, want %+v", payload.Totals, wantTotals)
	}

	if len(payload.ByModel) != 3 {
		t.Fatalf("by_model = %d rows, want 3", len(payload.ByModel))
	}
	if payload.ByModel[0].Model != "model-c" || payload.ByModel[0].TotalTokens != 100 ||
		payload.ByModel[1].Model != "model-b" || payload.ByModel[2].Model != "model-a" ||
		payload.ByModel[2].Requests != 2 || payload.ByModel[2].Failed != 1 {
		t.Fatalf("by_model = %+v, want token-descending aggregation with failed count", payload.ByModel)
	}

	if len(payload.Timeline) != 2 {
		t.Fatalf("timeline = %d points, want 2", len(payload.Timeline))
	}
	if payload.Timeline[0].Hour != hour.Unix() || payload.Timeline[0].Requests != 3 ||
		payload.Timeline[1].Hour != hour.Add(time.Hour).Unix() || payload.Timeline[1].Requests != 1 {
		t.Fatalf("timeline = %+v, want ascending hours with per-hour counts", payload.Timeline)
	}
}

func TestDeleteUsageHistoryClearsStore(t *testing.T) {
	store := withManagementUsageHistory(t)
	store.Add(usagehistory.Sample{
		Timestamp: time.Now(), Provider: "openai-compatibility", Model: "model-a", TotalTokens: 10,
	})

	rec := deleteUsageHistory(t)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d body=%s", rec.Code, http.StatusOK, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"cleared"`) {
		t.Fatalf("delete body = %s, want cleared status", rec.Body.String())
	}

	after := decodeUsageHistory(t, getUsageHistory(t))
	if after.Totals.Requests != 0 || len(after.ByModel) != 0 || len(after.Timeline) != 0 {
		t.Fatalf("payload after delete = %+v, want empty history", after)
	}
}

func TestDeleteUsageHistoryDisabled(t *testing.T) {
	previous := usagehistory.Global()
	usagehistory.SetGlobal(nil)
	t.Cleanup(func() { usagehistory.SetGlobal(previous) })

	rec := deleteUsageHistory(t)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"disabled"`) {
		t.Fatalf("status = %d body = %s, want disabled status", rec.Code, rec.Body.String())
	}
}
