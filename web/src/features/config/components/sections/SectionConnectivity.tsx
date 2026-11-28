import { useTranslation } from 'react-i18next';
import { Collapsible } from '@/components/ui/Collapsible';
import { useAuthStore, useNotificationStore } from '@/stores';
import { CONFIG_TAB_ICONS, SECTION_INDEX_LABELS } from '../../constants';
import {
  isRemoteConnection,
  shouldConfirmAllowRemoteOff,
  shouldConfirmDisableControlPanel,
} from '../../remoteSafety';
import type { ConfigSectionProps } from '../../types';
import { SectionCard } from '../SectionCard';
import {
  BlockSetting,
  FieldStack,
  SettingList,
  TextSetting,
  ToggleSetting,
} from '../fields/FieldPrimitives';
import { ApiKeysField, HostField, PortField } from '../fields/sharedFields';
import { getValidationMessage } from '../blocks/shared';
import { StringListEditor } from '../blocks/StringListEditor';
import { SectionDiscovery } from './SectionDiscovery';

const Icon = CONFIG_TAB_ICONS.connectivity;

/** 01 API  + TLS /  */
export function SectionConnectivity({
  values,
  validationErrors,
  disabled,
  animateIn,
  dirtyFields,
  onChange,
}: ConfigSectionProps) {
  const { t } = useTranslation();
  const fieldProps = { values, disabled, onChange };
  const restartWarning = t('config_management.visual.restart_required_note');
  // The server never reveals whether a key is set (the value is redacted
  // from the config document), but this session authenticated with a key,
  // so a stored key here means a key is set.
  const managementKeySet = useAuthStore((state) => state.managementKey) !== '';
  const showConfirmation = useNotificationStore((state) => state.showConfirmation);

  // P0-5: turning remote access OFF while connected from a remote host
  // locks this browser out of the management API at once (403). Ask
  // first; cancelling leaves the toggle exactly as it was. A local
  // client is never locked out, so no dialog is needed there.
  const handleAllowRemoteChange = (next: boolean) => {
    const isRemote = isRemoteConnection(
      useAuthStore.getState().apiBase,
      window.location.hostname
    );
    if (!shouldConfirmAllowRemoteOff(values.rmAllowRemote, next, isRemote)) {
      onChange({ rmAllowRemote: next });
      return;
    }
    showConfirmation({
      title: t('config_management.visual.sections.remote.allow_remote_off_confirm_title'),
      message: t('config_management.visual.sections.remote.allow_remote_off_confirm_message'),
      confirmText: t('config_management.visual.sections.remote.allow_remote_off_confirm'),
      cancelText: t('common.cancel'),
      variant: 'danger',
      onConfirm: () => onChange({ rmAllowRemote: false }),
    });
  };

  // P0-4: disabling the panel hides the panel itself, so ask first. The
  // toggle only changes on confirm; cancelling leaves it exactly as it was.
  const handleDisableControlPanelChange = (next: boolean) => {
    if (!shouldConfirmDisableControlPanel(values.rmDisableControlPanel, next)) {
      onChange({ rmDisableControlPanel: next });
      return;
    }
    showConfirmation({
      title: t('config_management.visual.sections.remote.disable_panel_confirm_title'),
      message: t('config_management.visual.sections.remote.disable_panel_confirm_message'),
      confirmText: t('config_management.visual.sections.remote.disable_panel_confirm'),
      cancelText: t('common.cancel'),
      variant: 'danger',
      onConfirm: () => onChange({ rmDisableControlPanel: true }),
    });
  };

  return (
    <SectionCard
      indexLabel={SECTION_INDEX_LABELS.connectivity}
      icon={<Icon size={16} />}
      title={t('config_management.visual.sections.connectivity.title')}
      animateIn={animateIn}
    >
      <SettingList>
        <HostField
          {...fieldProps}
          warning={dirtyFields?.has('host') ? restartWarning : undefined}
        />
        <PortField
          {...fieldProps}
          error={getValidationMessage(t, validationErrors?.port)}
          warning={dirtyFields?.has('port') ? restartWarning : undefined}
        />
      </SettingList>

      <ApiKeysField {...fieldProps} />

      <SettingList>
        <TextSetting
          fieldId="serverId"
          label={t('config_management.visual.serverExtras.serverId.label')}
          description={t('config_management.visual.serverExtras.serverId.hint')}
          value={values.serverId}
          onChange={(serverId) => onChange({ serverId })}
          disabled={disabled}
          error={getValidationMessage(t, validationErrors?.serverId)}
        />
        <TextSetting
          fieldId="githubToken"
          label={t('config_management.visual.sections.server.github_token')}
          description={t('config_management.visual.sections.server.github_token_hint')}
          type="password"
          autoComplete="new-password"
          value={values.githubToken}
          onChange={(githubToken) => onChange({ githubToken })}
          disabled={disabled}
        />
        <BlockSetting
          fieldId="trustedProxies"
          label={t('config_management.visual.serverExtras.trustedProxies.label')}
          description={t('config_management.visual.serverExtras.trustedProxies.hint')}
          //  IP
          keepDescriptionVisible
          error={getValidationMessage(t, validationErrors?.trustedProxies)}
        >
          <StringListEditor
            value={values.trustedProxies}
            disabled={disabled}
            placeholder="192.168.0.0/24"
            inputAriaLabel={t('config_management.visual.serverExtras.trustedProxies.label')}
            onChange={(trustedProxies) => onChange({ trustedProxies })}
          />
        </BlockSetting>
      </SettingList>

      <SettingList>
        <ToggleSetting
          fieldId="publicModelsEndpoint"
          wide
          label={t('config_management.visual.sections.connectivity.public_models_endpoint')}
          description={t('config_management.visual.sections.connectivity.public_models_endpoint_desc')}
          keepDescriptionVisible
          checked={values.publicModelsEndpoint}
          disabled={disabled}
          onChange={(publicModelsEndpoint) => onChange({ publicModelsEndpoint })}
        />
      </SettingList>

      <Collapsible label={t('config_management.visual.sections.tls.title')} defaultOpen={false}>
        <SettingList>
          <ToggleSetting
            fieldId="tlsEnable"
            wide
            label={t('config_management.visual.sections.tls.enable')}
            checked={values.tlsEnable}
            disabled={disabled}
            onChange={(tlsEnable) => onChange({ tlsEnable })}
            warning={dirtyFields?.has('tlsEnable') ? restartWarning : undefined}
          />
          {values.tlsEnable ? (
            <>
              <TextSetting
                fieldId="tlsCert"
                size="lg"
                label={t('config_management.visual.sections.tls.cert')}
                placeholder="/path/to/cert.pem"
                value={values.tlsCert}
                onChange={(tlsCert) => onChange({ tlsCert })}
                disabled={disabled}
                error={getValidationMessage(t, validationErrors?.tlsCert)}
              />
              <TextSetting
                fieldId="tlsKey"
                size="lg"
                label={t('config_management.visual.sections.tls.key')}
                placeholder="/path/to/key.pem"
                value={values.tlsKey}
                onChange={(tlsKey) => onChange({ tlsKey })}
                disabled={disabled}
                error={getValidationMessage(t, validationErrors?.tlsKey)}
              />
            </>
          ) : null}
        </SettingList>
      </Collapsible>

      <Collapsible label={t('config_management.visual.sections.remote.title')} defaultOpen={false}>
        <FieldStack>
          <SettingList>
            <ToggleSetting
              fieldId="rmAllowRemote"
              label={t('config_management.visual.sections.remote.allow_remote')}
              description={t('config_management.visual.sections.remote.allow_remote_desc')}
              // 
              keepDescriptionVisible
              checked={values.rmAllowRemote}
              disabled={disabled}
              onChange={handleAllowRemoteChange}
            />
            <ToggleSetting
              fieldId="rmDisableControlPanel"
              label={t('config_management.visual.sections.remote.disable_panel')}
              checked={values.rmDisableControlPanel}
              disabled={disabled}
              onChange={handleDisableControlPanelChange}
            />
            <ToggleSetting
              fieldId="rmDisableAutoUpdatePanel"
              label={t('config_management.visual.sections.remote.disable_auto_update_panel')}
              description={t(
                'config_management.visual.sections.remote.disable_auto_update_panel_desc'
              )}
              checked={values.rmDisableAutoUpdatePanel}
              disabled={disabled}
              onChange={(rmDisableAutoUpdatePanel) => onChange({ rmDisableAutoUpdatePanel })}
            />
          </SettingList>
          <SettingList>
            <TextSetting
              fieldId="rmSecretKey"
              label={t('config_management.visual.sections.remote.secret_key')}
              description={t('config_management.visual.sections.remote.secret_key_hint')}
              keepDescriptionVisible
              type="password"
              autoComplete="new-password"
              placeholder={t('config_management.visual.sections.remote.secret_key_placeholder')}
              value={values.rmSecretKey}
              onChange={(rmSecretKey) => onChange({ rmSecretKey })}
              disabled={disabled}
              aside={
                managementKeySet
                  ? t('config_management.visual.sections.remote.secret_key_set')
                  : t('config_management.visual.sections.remote.secret_key_not_set')
              }
            />
            {values.rmSecretKey ? (
              <TextSetting
                fieldId="rmSecretKeyConfirm"
                label={t('config_management.visual.sections.remote.secret_key_confirm')}
                type="password"
                autoComplete="new-password"
                placeholder={t(
                  'config_management.visual.sections.remote.secret_key_confirm_placeholder'
                )}
                value={values.rmSecretKeyConfirm}
                onChange={(rmSecretKeyConfirm) => onChange({ rmSecretKeyConfirm })}
                disabled={disabled}
                error={getValidationMessage(t, validationErrors?.rmSecretKeyConfirm)}
              />
            ) : null}
            <TextSetting
              fieldId="rmPanelRepo"
              size="lg"
              label={t('config_management.visual.sections.remote.panel_repo')}
              placeholder="https://github.com/router-for-me/Cli-Proxy-API-Management-Center"
              value={values.rmPanelRepo}
              onChange={(rmPanelRepo) => onChange({ rmPanelRepo })}
              disabled={disabled}
            />
          </SettingList>
        </FieldStack>
      </Collapsible>

      <SectionDiscovery
        values={values}
        validationErrors={validationErrors}
        disabled={disabled}
        onChange={onChange}
      />
    </SectionCard>
  );
}
