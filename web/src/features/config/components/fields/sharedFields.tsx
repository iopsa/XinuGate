// 6 SectionCommon tab
//  JSX 
//  tab DOM id 

import { useTranslation } from 'react-i18next';
import type { VisualConfigValues } from '@/types/visualConfig';
import { SPONSORS } from '../../sponsors';
import { ApiKeysCardEditor } from '../blocks/ApiKeysCardEditor';
import { SettingCell, SettingList, TextSetting, ToggleSetting } from './FieldPrimitives';
import fieldStyles from './Field.module.scss';

export type SharedFieldProps = {
  values: VisualConfigValues;
  disabled: boolean;
  onChange: (patch: Partial<VisualConfigValues>) => void;
  /**
   * SettingList  props 
   *  SettingList 
   */
  wide?: boolean;
  /** Non-blocking warning rendered under the field (e.g. restart required). */
  warning?: string;
};

export function HostField({ values, disabled, onChange, wide, warning }: SharedFieldProps) {
  const { t } = useTranslation();
  return (
    <TextSetting
      fieldId="host"
      wide={wide}
      label={t('config_management.visual.sections.server.host')}
      placeholder="0.0.0.0"
      value={values.host}
      onChange={(host) => onChange({ host })}
      disabled={disabled}
      warning={warning}
    />
  );
}

export function PortField({
  values,
  disabled,
  onChange,
  error,
  wide,
  warning,
}: SharedFieldProps & { error?: string }) {
  const { t } = useTranslation();
  return (
    <TextSetting
      fieldId="port"
      wide={wide}
      label={t('config_management.visual.sections.server.port')}
      type="number"
      size="sm"
      placeholder="8317"
      value={values.port}
      onChange={(port) => onChange({ port })}
      disabled={disabled}
      error={error}
      warning={warning}
    />
  );
}

// P2-8: the sponsor link is a separate labelled aside row below the
// Proxy URL field, not an `aside` inside the field row. The link itself
// is unchanged (sponsors.ts).
function ProxySponsorAside({ wide }: { wide?: boolean }) {
  void wide; // SettingList may clone spanned rows with wide; ignored here.
  const { t } = useTranslation();
  const sponsor = SPONSORS[0];
  if (!sponsor) return null;
  return (
    <div className={fieldStyles.fieldSponsorAside}>
      <span className={fieldStyles.fieldSponsorLabel}>
        {t('config_management.visual.sections.network.proxy_url_sponsor_label')}
      </span>
      <span>{t('config_management.visual.sections.network.proxy_url_sponsor_hint')}</span>
      <a
        className={fieldStyles.fieldSponsorLink}
        href={sponsor.url}
        target="_blank"
        rel="noopener noreferrer sponsored"
      >
        {sponsor.logo ? (
          <img className={fieldStyles.fieldSponsorLogo} src={sponsor.logo} alt="" />
        ) : null}
        {sponsor.name}
      </a>
    </div>
  );
}

export function ProxyUrlField({ values, disabled, onChange, wide }: SharedFieldProps) {
  const { t } = useTranslation();
  return (
    <>
      <TextSetting
        fieldId="proxyUrl"
        wide={wide}
        size="lg"
        label={t('config_management.visual.sections.network.proxy_url')}
        placeholder="socks5://user:pass@127.0.0.1:1080/"
        value={values.proxyUrl}
        onChange={(proxyUrl) => onChange({ proxyUrl })}
        disabled={disabled}
      />
      <ProxySponsorAside wide />
    </>
  );
}

export function ApiKeysField({ values, disabled, onChange }: SharedFieldProps) {
  return (
    <SettingList>
      <SettingCell fieldId="apiKeys">
        <ApiKeysCardEditor
          value={values.apiKeysText}
          disabled={disabled}
          onChange={(apiKeysText) => onChange({ apiKeysText })}
        />
      </SettingCell>
    </SettingList>
  );
}

export function DebugToggle({ values, disabled, onChange, wide }: SharedFieldProps) {
  const { t } = useTranslation();
  return (
    <ToggleSetting
      fieldId="debug"
      wide={wide}
      label={t('config_management.visual.sections.system.debug')}
      description={t('config_management.visual.sections.system.debug_level_hint')}
      checked={values.debug}
      disabled={disabled}
      onChange={(debug) => onChange({ debug })}
    />
  );
}

export function LoggingToFileToggle({ values, disabled, onChange, wide }: SharedFieldProps) {
  const { t } = useTranslation();
  return (
    <ToggleSetting
      fieldId="loggingToFile"
      wide={wide}
      label={t('config_management.visual.sections.system.logging_to_file')}
      description={t('config_management.visual.sections.system.logging_to_file_hint')}
      checked={values.loggingToFile}
      disabled={disabled}
      onChange={(loggingToFile) => onChange({ loggingToFile })}
    />
  );
}
