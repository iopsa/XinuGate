package logging

import (
	"context"
	"time"
)

type requestStartTimeKey struct{}

// WithRequestStartTime attaches the inbound handler start time to ctx. The
// gateway records it in GinLogrusLogger, before routing and provider
// selection, so usage sinks can measure queue + translation time instead of
// only executor time.
func WithRequestStartTime(ctx context.Context, start time.Time) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	return context.WithValue(ctx, requestStartTimeKey{}, start)
}

// RequestStartTimeFromContext returns the inbound handler start time carried
// by ctx, if any.
func RequestStartTimeFromContext(ctx context.Context) (time.Time, bool) {
	if ctx == nil {
		return time.Time{}, false
	}
	start, ok := ctx.Value(requestStartTimeKey{}).(time.Time)
	if !ok || start.IsZero() {
		return time.Time{}, false
	}
	return start, true
}
