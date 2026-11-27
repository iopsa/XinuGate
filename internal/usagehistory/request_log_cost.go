package usagehistory

// EstimatedCost recomputes the bucket-equivalent estimated cost of one
// request-log row, mirroring Store.Add exactly: the free-provider gate,
// the rate lookup, and estimateCost with uncached input = tokens_in -
// cache_read - cache_creation (the bucket path receives the same split as
// Sample.UncachedInput/CacheRead/CacheWrite, built from the same token
// breakdown). A negative uncached split (an inconsistent row, which the
// writer never produces) is clamped to zero.
//
// This is what the usage-analytics endpoint uses to price request-log rows
// in the apiKeyIds-filtered mode, where buckets cannot be used. For the
// live rows (free models) both paths agree at $0; the mirror is verified
// by TestRequestLogEstimatedCostMirrorsBucketCost.
func (l *RequestLog) EstimatedCost() float64 {
	if l == nil || IsFreeProvider(l.Provider) {
		return 0
	}
	rate, ok := rateFor(l.Model)
	if !ok {
		return 0
	}
	uncached := l.TokensIn - l.CacheRead - l.CacheCreation
	if uncached < 0 {
		uncached = 0
	}
	return estimateCost(rate, uncached, l.CacheRead, l.CacheCreation, l.TokensOut)
}
