// Filter bar for the rebuilt Usage Overview (Omniroute §4.1): period
// selector (Last 24h/7D/30D/90D/YTD/All + Custom), API-key multi-select, and the
// Compact/Exact token display toggle. Deliberately NO provider/model/
// account filter here (those stay in the Breakdown tab) and NO export
// button (export stays in the Breakdown tab).

import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ANALYTICS_RANGES,
  customRangePresets,
  datetimeLocalToRFC3339,
  formatCustomLabel,
  type AnalyticsRange,
} from './analyticsView';
import type { UsageAnalyticsApiKeyRow } from '@/services/api/usage';
import styles from './usage.module.scss';

export interface CustomRangeValue {
  start: string;
  end: string;
}

interface AnalyticsFilterBarProps {
  range: AnalyticsRange;
  custom: CustomRangeValue;
  onRangeChange: (range: AnalyticsRange, custom?: CustomRangeValue) => void;
  keyOptions: UsageAnalyticsApiKeyRow[];
  selectedKeyIds: string[];
  onKeyIdsChange: (ids: string[]) => void;
  exact: boolean;
  onExactChange: (exact: boolean) => void;
}

export function AnalyticsFilterBar({
  range,
  custom,
  onRangeChange,
  keyOptions,
  selectedKeyIds,
  onKeyIdsChange,
  exact,
  onExactChange,
}: AnalyticsFilterBarProps) {
  const { t } = useTranslation();
  const [customOpen, setCustomOpen] = useState(false);
  const [customStart, setCustomStart] = useState(custom.start);
  const [customEnd, setCustomEnd] = useState(custom.end);
  const [keyOpen, setKeyOpen] = useState(false);
  const [keySearch, setKeySearch] = useState('');

  const presets = useMemo(() => customRangePresets(), []);
  const visibleKeys = useMemo(() => {
    const needle = keySearch.trim().toLowerCase();
    if (!needle) return keyOptions;
    return keyOptions.filter(
      (row) =>
        row.apiKey.toLowerCase().includes(needle) ||
        row.apiKeyId.toLowerCase().includes(needle) ||
        row.apiKeyName.toLowerCase().includes(needle)
    );
  }, [keyOptions, keySearch]);

  const openCustom = () => {
    setCustomStart(custom.start);
    setCustomEnd(custom.end);
    setCustomOpen(true);
  };

  const applyCustomRange = (start: string, end: string) => {
    if (!start || !end) return;
    if (datetimeLocalToRFC3339(start) === '' || datetimeLocalToRFC3339(end) === '') return;
    if (new Date(end).getTime() <= new Date(start).getTime()) return;
    onRangeChange('custom', { start, end });
    setCustomOpen(false);
  };

  const applyCustom = () => applyCustomRange(customStart, customEnd);

  const toggleKey = (id: string) => {
    onKeyIdsChange(
      selectedKeyIds.includes(id)
        ? selectedKeyIds.filter((entry) => entry !== id)
        : [...selectedKeyIds, id]
    );
  };

  return (
    <div className={styles.analyticsFilterBar}>
      <div className={styles.periodGroup} role="group" aria-label={t('usage.analytics_period')}>
        {ANALYTICS_RANGES.map((value) => (
          <button
            key={value}
            type="button"
            className={[styles.toggleBtn, range === value && styles.toggleActive]
              .filter(Boolean)
              .join(' ')}
            aria-pressed={range === value}
            onClick={() => {
              setCustomOpen(false);
              onRangeChange(value);
            }}
          >
            {t(`usage.analytics_range_${value}`)}
          </button>
        ))}
        <button
          type="button"
          className={[styles.toggleBtn, range === 'custom' && styles.toggleActive]
            .filter(Boolean)
            .join(' ')}
          aria-pressed={range === 'custom'}
          aria-expanded={customOpen}
          onClick={() => (customOpen ? setCustomOpen(false) : openCustom())}
        >
          {range === 'custom'
            ? formatCustomLabel(custom.start, custom.end)
            : t('usage.analytics_range_custom')}
        </button>
        {range === 'custom' && (
          <button
            type="button"
            className={styles.rangeResetBtn}
            aria-label={t('usage.analytics_custom_reset')}
            title={t('usage.analytics_custom_reset')}
            onClick={() => {
              setCustomOpen(false);
              onRangeChange('30d');
            }}
          >
            ×
          </button>
        )}
      </div>

      {customOpen && (
        <div
          className={styles.customPopover}
          role="dialog"
          aria-label={t('usage.analytics_range_custom')}
        >
          <div className={styles.presetRow}>
            {presets.map((preset) => (
              <button
                key={preset.key}
                type="button"
                className={styles.presetBtn}
                onClick={() => {
                  setCustomStart(preset.start);
                  setCustomEnd(preset.end);
                  // Presets apply immediately; the inputs stay editable
                  // and Apply re-applies whatever they hold.
                  applyCustomRange(preset.start, preset.end);
                }}
              >
                {t(`usage.analytics_preset_${preset.key}`)}
              </button>
            ))}
          </div>
          <div className={styles.customInputs}>
            <label>
              <span>{t('usage.analytics_custom_start')}</span>
              <input
                type="datetime-local"
                value={customStart}
                onChange={(event) => setCustomStart(event.target.value)}
              />
            </label>
            <label>
              <span>{t('usage.analytics_custom_end')}</span>
              <input
                type="datetime-local"
                value={customEnd}
                onChange={(event) => setCustomEnd(event.target.value)}
              />
            </label>
            <button
              type="button"
              className={styles.applyBtn}
              disabled={!customStart || !customEnd}
              onClick={applyCustom}
            >
              {t('usage.analytics_custom_apply')}
            </button>
          </div>
          <p className={styles.customHint}>{t('usage.analytics_custom_wib_hint')}</p>
        </div>
      )}

      <div className={styles.keyFilter}>
        <button
          type="button"
          className={styles.keyFilterBtn}
          aria-expanded={keyOpen}
          onClick={() => setKeyOpen((open) => !open)}
        >
          {selectedKeyIds.length > 0
            ? t('usage.analytics_key_filter_active', { count: selectedKeyIds.length })
            : t('usage.analytics_key_filter')}
        </button>
        {keyOpen && (
          <>
            <div
              className={styles.dropdownBackdrop}
              aria-hidden="true"
              onClick={() => setKeyOpen(false)}
            />
            <div
              className={styles.keyDropdown}
              role="dialog"
              aria-label={t('usage.analytics_key_filter')}
            >
              <input
                type="search"
                className={styles.searchInput}
                value={keySearch}
                placeholder={t('usage.analytics_key_filter_search')}
                onChange={(event) => setKeySearch(event.target.value)}
              />
              {visibleKeys.length === 0 ? (
                <p className={styles.empty}>{t('usage.analytics_key_filter_none')}</p>
              ) : (
                <ul className={styles.keyList}>
                  {visibleKeys.map((row) => (
                    <li key={row.apiKeyId}>
                      <label>
                        <input
                          type="checkbox"
                          checked={selectedKeyIds.includes(row.apiKeyId)}
                          onChange={() => toggleKey(row.apiKeyId)}
                        />
                        <span title={row.apiKeyName || row.apiKeyId}>{row.apiKey}</span>
                        <em>{row.requests}</em>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
              {selectedKeyIds.length > 0 && (
                <button
                  type="button"
                  className={styles.clearBtn}
                  onClick={() => {
                    onKeyIdsChange([]);
                    setKeyOpen(false);
                  }}
                >
                  {t('usage.analytics_key_filter_clear')}
                </button>
              )}
            </div>
          </>
        )}
      </div>

      <div
        className={styles.chartToggle}
        role="group"
        aria-label={t('usage.analytics_token_display')}
      >
        {(['compact', 'exact'] as const).map((value) => (
          <button
            key={value}
            type="button"
            className={[styles.toggleBtn, (value === 'exact') === exact && styles.toggleActive]
              .filter(Boolean)
              .join(' ')}
            aria-pressed={(value === 'exact') === exact}
            onClick={() => onExactChange(value === 'exact')}
          >
            {t(
              value === 'compact'
                ? 'usage.analytics_tokens_compact'
                : 'usage.analytics_tokens_exact'
            )}
          </button>
        ))}
      </div>
    </div>
  );
}
