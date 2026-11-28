import { useTranslation } from 'react-i18next';
import { CONFIG_TAB_ICONS, SECTION_INDEX_LABELS } from '../../constants';
import type { ConfigSectionProps } from '../../types';
import { SectionCard } from '../SectionCard';
import { SettingList, TextSetting, ToggleSetting } from '../fields/FieldPrimitives';
import { DebugToggle, LoggingToFileToggle } from '../fields/sharedFields';
import { getValidationMessage } from '../blocks/shared';

const Icon = CONFIG_TAB_ICONS.logging;

/** 03  */
export function SectionLogging({
  values,
  validationErrors,
  disabled,
  animateIn,
  dirtyFields,
  onChange,
}: ConfigSectionProps) {
  const { t } = useTranslation();
  const fieldProps = { values, disabled, onChange };

  return (
    <SectionCard
      indexLabel={SECTION_INDEX_LABELS.logging}
      icon={<Icon size={16} />}
      title={t('config_management.visual.sections.logging.title')}
      animateIn={animateIn}
    >
      <SettingList>
        <DebugToggle {...fieldProps} />
        <ToggleSetting
          fieldId="commercialMode"
          label={t('config_management.visual.sections.system.commercial_mode')}
          description={t('config_management.visual.sections.system.commercial_mode_desc')}
          checked={values.commercialMode}
          disabled={disabled}
          onChange={(commercialMode) => onChange({ commercialMode })}
          warning={
            dirtyFields?.has('commercialMode')
              ? t('config_management.visual.restart_required_note')
              : undefined
          }
        />
        <LoggingToFileToggle {...fieldProps} />
        <ToggleSetting
          fieldId="requestLog"
          label={t('config_management.visual.sections.system.request_log')}
          description={t('config_management.visual.sections.system.request_log_hint')}
          checked={values.requestLog}
          disabled={disabled}
          onChange={(requestLog) => onChange({ requestLog })}
        />
      </SettingList>

      <SettingList>
        <TextSetting
          fieldId="logsMaxTotalSizeMb"
          size="sm"
          label={t('config_management.visual.sections.system.logs_max_size')}
          description={t('config_management.visual.sections.system.logs_max_size_hint')}
          type="number"
          placeholder="500"
          value={values.logsMaxTotalSizeMb}
          onChange={(logsMaxTotalSizeMb) => onChange({ logsMaxTotalSizeMb })}
          disabled={disabled}
          error={getValidationMessage(t, validationErrors?.logsMaxTotalSizeMb)}
        />
        <TextSetting
          fieldId="errorLogsMaxFiles"
          size="sm"
          label={t('config_management.visual.sections.system.error_logs_max_files')}
          type="number"
          placeholder="10"
          value={values.errorLogsMaxFiles}
          onChange={(errorLogsMaxFiles) => onChange({ errorLogsMaxFiles })}
          disabled={disabled}
          error={getValidationMessage(t, validationErrors?.errorLogsMaxFiles)}
        />
        <TextSetting
          fieldId="redisUsageQueueRetentionSeconds"
          size="sm"
          label={t('config_management.visual.sections.system.redis_usage_retention')}
          description={t('config_management.visual.sections.system.redis_usage_retention_hint')}
          type="number"
          min={1}
          max={3600}
          placeholder="60"
          value={values.redisUsageQueueRetentionSeconds}
          onChange={(redisUsageQueueRetentionSeconds) =>
            onChange({ redisUsageQueueRetentionSeconds })
          }
          disabled={disabled}
          error={getValidationMessage(t, validationErrors?.redisUsageQueueRetentionSeconds)}
        />
      </SettingList>

      <SettingList>
        <ToggleSetting
          fieldId="usageStatisticsEnabled"
          label={t('config_management.visual.sections.system.usage_statistics_enabled')}
          checked={values.usageStatisticsEnabled}
          disabled={disabled}
          onChange={(usageStatisticsEnabled) => onChange({ usageStatisticsEnabled })}
        />
      </SettingList>
    </SectionCard>
  );
}
