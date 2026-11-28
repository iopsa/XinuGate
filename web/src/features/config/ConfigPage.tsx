import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { usePageTransitionLayer } from '@/components/common/PageTransitionLayer';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { useRevealGroup } from '@/hooks/motion';
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard';
import { useVisualConfig } from '@/hooks/useVisualConfig';
import { useAuthStore, useNotificationStore } from '@/stores';
import {
  CONFIG_MODE_STORAGE_KEY,
  CONFIG_SECTION_STORAGE_KEY,
  LEGACY_EDITOR_MODE_STORAGE_KEY,
  configPanelDomId,
  configTabDomId,
  type ConfigEditorMode,
  type ConfigTabId,
} from './constants';
import {
  CONFIG_FIELD_COUNT,
  buildHeaderMeta,
  countSectionErrors,
  countTotalErrors,
  readSavedSection,
  resolveDirtyTabs,
  resolveRestartRequiredTabs,
  resolveStatus,
} from './uiState';
import { findConfigFieldById } from './searchIndex';
import { hasRestartRequiredChange } from './restartRequired';
import { buildVisualFieldDiff, type VisualFieldChange } from './visualFieldDiff';
import { useConfigDocument } from './hooks/useConfigDocument';
import { useFieldJump } from './hooks/useFieldJump';
import { ConfigHeader } from './components/ConfigHeader';
import { ConfigSearch } from './components/ConfigSearch';
import { ConfigTabs } from './components/ConfigTabs';
import { SaveConfirmModal } from './components/SaveConfirmModal';
import { FloatingSaveBar } from './components/FloatingSaveBar';
import { SectionAdvanced } from './components/sections/SectionAdvanced';
import { SectionCommon } from './components/sections/SectionCommon';
import { SectionConnectivity } from './components/sections/SectionConnectivity';
import { SectionLogging } from './components/sections/SectionLogging';
import { SectionNetwork } from './components/sections/SectionNetwork';
import { SectionPayload } from './components/sections/SectionPayload';
import { SectionStreaming } from './components/sections/SectionStreaming';
import styles from './ConfigPage.module.scss';

/**  0.28s + 0.45s  animateIn tab  */
const ENTRANCE_BUDGET_MS = 800;

export function ConfigPage() {
  const { t } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const requestedFieldEntry = useMemo(() => {
    const fieldId = new URLSearchParams(location.search).get('field');
    return findConfigFieldById(fieldId);
  }, [location.search]);
  const pageTransitionLayer = usePageTransitionLayer();
  const isCurrentLayer = pageTransitionLayer ? pageTransitionLayer.isCurrentLayer : true;
  const showNotification = useNotificationStore((state) => state.showNotification);
  const connectionStatus = useAuthStore((state) => state.connectionStatus);
  const isMobile = useMediaQuery('(max-width: 768px)');
  const revealRef = useRevealGroup<HTMLDivElement>();

  const {
    visualValues,
    baselineValues,
    visualDirty,
    visualDirtyFields,
    visualParseError,
    visualValidationErrors,
    visualHasPayloadValidationErrors,
    loadVisualValuesFromYaml,
    rebaseVisualValuesFromYaml,
    applyVisualChangesToYaml,
    setVisualValues,
  } = useVisualConfig();

  // Source mode is intentionally hidden from this deployment. The editor is
  // always visual and opens on Access & Authentication.
  const mode: ConfigEditorMode = 'visual';
  const [activeSection, setActiveSection] = useState<ConfigTabId>(
    () =>
      requestedFieldEntry?.sectionId ??
      readSavedSection(localStorage.getItem(CONFIG_SECTION_STORAGE_KEY))
  );
  const handledRequestedFieldRef = useRef<string | null>(null);
  //  true tab 
  const [animateCards, setAnimateCards] = useState(true);
  useEffect(() => {
    const timer = window.setTimeout(() => setAnimateCards(false), ENTRANCE_BUDGET_MS);
    return () => window.clearTimeout(timer);
  }, []);

  // /
  useEffect(() => {
    localStorage.removeItem(LEGACY_EDITOR_MODE_STORAGE_KEY);
  }, []);

  // P0-3: a typed (non-empty) management key rotates the key on save;
  // the session is logged out once the save succeeds.
  const managementKeyChanged =
    visualDirtyFields.has('rmSecretKey') && visualValues.rmSecretKey.trim() !== '';

  const doc = useConfigDocument({
    mode,
    visualDirty,
    visualParseError,
    loadVisualValuesFromYaml,
    rebaseVisualValuesFromYaml,
    applyVisualChangesToYaml,
    managementKeyChanged,
  });

  const disableControls = connectionStatus !== 'connected';
  const hasVisualModeError = !!visualParseError;
  const hasVisualValidationErrors =
    mode === 'visual' &&
    (Object.values(visualValidationErrors).some(Boolean) || visualHasPayloadValidationErrors);

  const unsavedChangesDialog = useMemo(
    () => ({
      title: t('common.unsaved_changes_title'),
      message: t('common.unsaved_changes_message'),
      confirmText: t('common.confirm'),
      cancelText: t('common.cancel'),
    }),
    [t]
  );

  useUnsavedChangesGuard({
    enabled: isCurrentLayer,
    shouldBlock: doc.isDirty,
    dialog: unsavedChangesDialog,
  });

  useEffect(() => {
    if (!visualParseError) return;
    showNotification(
      t('config_management.visual_mode_unavailable_detail', { message: visualParseError }),
      'error'
    );
  }, [showNotification, t, visualParseError]);

  const handleSectionChange = useCallback((sectionId: ConfigTabId) => {
    setActiveSection(sectionId);
    localStorage.setItem(CONFIG_SECTION_STORAGE_KEY, sectionId);
  }, []);

  const { jumpToField } = useFieldJump({
    values: visualValues,
    setActiveSection: handleSectionChange,
  });

  useEffect(() => {
    if (!requestedFieldEntry || handledRequestedFieldRef.current === requestedFieldEntry.fieldId) {
      return;
    }

    handledRequestedFieldRef.current = requestedFieldEntry.fieldId;
    localStorage.setItem(CONFIG_MODE_STORAGE_KEY, 'visual');
    jumpToField(requestedFieldEntry);

    const nextSearchParams = new URLSearchParams(location.search);
    nextSearchParams.delete('field');
    const nextSearch = nextSearchParams.toString();
    void navigate(
      {
        pathname: location.pathname,
        search: nextSearch ? `?${nextSearch}` : '',
        hash: location.hash,
      },
      { replace: true }
    );
  }, [
    jumpToField,
    location.hash,
    location.pathname,
    location.search,
    navigate,
    requestedFieldEntry,
  ]);

  const errorCounts = useMemo(
    () => countSectionErrors(visualValidationErrors, visualHasPayloadValidationErrors),
    [visualHasPayloadValidationErrors, visualValidationErrors]
  );
  const dirtyTabs = useMemo(() => resolveDirtyTabs(visualDirtyFields), [visualDirtyFields]);
  const restartRequiredTabs = useMemo(
    () => resolveRestartRequiredTabs(visualDirtyFields),
    [visualDirtyFields]
  );
  const totalErrors = useMemo(
    () => countTotalErrors(visualValidationErrors, visualHasPayloadValidationErrors),
    [visualHasPayloadValidationErrors, visualValidationErrors]
  );

  const status = resolveStatus({
    disconnected: disableControls,
    loading: doc.loading,
    loadFailed: Boolean(doc.error),
    yamlError: hasVisualModeError,
    validationBlocked: hasVisualValidationErrors,
    saving: doc.saving,
    dirty: doc.isDirty,
  });
  const headerMeta = buildHeaderMeta({
    fieldCount: CONFIG_FIELD_COUNT,
    status,
    dirtyCount: visualDirtyFields.size,
    sourceDirty: doc.sourceDirty,
    errorCount: mode === 'visual' ? totalErrors : 0,
  });

  const saveDisabled =
    disableControls ||
    doc.loading ||
    doc.saving ||
    !doc.isDirty ||
    doc.diffModalOpen ||
    hasVisualModeError ||
    hasVisualValidationErrors;

  const sectionProps = {
    values: visualValues,
    validationErrors: visualValidationErrors,
    disabled:
      disableControls || doc.loading || doc.saving || doc.diffModalOpen || doc.recoveryRequired,
    animateIn: animateCards,
    dirtyFields: visualDirtyFields,
    onChange: setVisualValues,
  };

  const restartRequiredChange = useMemo(
    () => hasRestartRequiredChange(visualDirtyFields),
    [visualDirtyFields]
  );

  // P0-6: field-level diff for the save confirmation modal (baseline vs
  // draft, dirty fields only; secrets stay masked).
  const managementKeySet = useAuthStore((state) => state.managementKey) !== '';
  const visualFieldDiff: VisualFieldChange[] = useMemo(
    () =>
      buildVisualFieldDiff(baselineValues, visualValues, visualDirtyFields, {
        managementKeySet,
      }),
    [baselineValues, visualValues, visualDirtyFields, managementKeySet]
  );

  const renderActiveSection = () => {
    switch (activeSection) {
      case 'common':
        return <SectionCommon {...sectionProps} />;
      case 'connectivity':
        return <SectionConnectivity {...sectionProps} />;
      case 'network':
        return <SectionNetwork {...sectionProps} />;
      case 'logging':
        return <SectionLogging {...sectionProps} />;
      case 'streaming':
        return <SectionStreaming {...sectionProps} />;
      case 'advanced':
        return <SectionAdvanced {...sectionProps} />;
      case 'payload':
        return <SectionPayload {...sectionProps} />;
    }
  };

  return (
    <div className={styles.page} ref={revealRef}>
      <ConfigHeader
        meta={headerMeta}
        reloadDisabled={doc.loading || doc.saving}
        reloading={doc.loading}
        onReload={doc.handleReload}
      />

      {doc.error && (
        <div className="error-box" role="alert">
          {doc.error}
        </div>
      )}
      {!doc.error && visualParseError && (
        <div className="error-box" role="alert">
          {t('config_management.visual_mode_unavailable_detail', { message: visualParseError })}
        </div>
      )}

      <div className={styles.toolbar} data-reveal>
        <ConfigSearch disabled={disableControls || doc.loading} onJump={jumpToField} />
      </div>

      <div className={styles.tabsRow} data-reveal>
        <ConfigTabs
          active={activeSection}
          errorCounts={errorCounts}
          dirtyTabs={dirtyTabs}
          restartRequiredTabs={restartRequiredTabs}
          disabled={doc.saving || doc.loading}
          onChange={handleSectionChange}
        />
      </div>
      <div
        className={styles.panel}
        role="tabpanel"
        id={configPanelDomId(activeSection)}
        aria-labelledby={configTabDomId(activeSection)}
      >
        {renderActiveSection()}
      </div>

      <FloatingSaveBar
        visible={isCurrentLayer && doc.isDirty}
        statusText={t(
          doc.recoveryRequired
            ? 'config_management.precise_save_recovery_required'
            : isMobile
              ? status.shortLabelKey
              : status.labelKey
        )}
        statusTone={status.tone}
        saving={doc.saving}
        saveDisabled={saveDisabled}
        discardDisabled={doc.loading || doc.saving}
        onSave={doc.handleSave}
        onDiscard={doc.handleDiscard}
      />

      <SaveConfirmModal
        open={doc.diffModalOpen}
        onConfirm={doc.handleConfirmSave}
        onCancel={doc.closeDiff}
        loading={doc.saving}
        hasRestartRequiredChange={restartRequiredChange}
        changes={visualFieldDiff}
      />
    </div>
  );
}
