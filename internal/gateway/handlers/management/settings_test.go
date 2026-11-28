package management

import "testing"

func TestWritableSettingKeyOnlyAllowsKnownSettings(t *testing.T) {
	for _, key := range []string{"debug", "request_retry", "auth_dir", "management_allow_remote", "log_level"} {
		if !writableSettingKey(key) {
			t.Errorf("writableSettingKey(%q) = false, want true", key)
		}
	}
	for _, key := range []string{
		"port", "data_dir", "db_path", "auto_update",
		"initial_password_hash", "bootstrapped_at", "credentials_encryption",
		"unknown_setting", "",
	} {
		if writableSettingKey(key) {
			t.Errorf("writableSettingKey(%q) = true, want false", key)
		}
	}
}
