package usagehistory

// AllRequestLogsSince returns every request-log row at or after
// sinceMillis, oldest first, with no page cap. Unlike ListRequestLogs
// (which caps pages at 500 rows), the usage-analytics aggregation must see
// the whole window, so it reads through this method. Rows still pending in
// memory (not yet flushed to SQLite) are not visible here, same as for
// the Logs page.
func (s *Store) AllRequestLogsSince(sinceMillis int64) ([]*RequestLog, error) {
	if s == nil || s.sqliteDB == nil {
		return nil, nil
	}
	dbRows, err := s.sqliteDB.Query(`SELECT `+requestLogRowColumns+` FROM request_logs WHERE timestamp >= ? ORDER BY timestamp ASC, id ASC`, sinceMillis)
	if err != nil {
		return nil, err
	}
	defer dbRows.Close()
	return scanRequestLogRows(dbRows)
}
