import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Skeleton } from '@/components/ui/Skeleton';
import { ToggleSwitch } from '@/components/ui/ToggleSwitch';
import {
  IconAlertTriangle,
  IconChevronDown,
  IconLock,
  IconRefreshCw,
  IconSearch,
} from '@/components/ui/icons';
import { useHeaderRefresh } from '@/hooks/useHeaderRefresh';
import { AUTH_FILE_ICONS, getTypeLabel } from '@/features/authFiles/constants';
import { PROVIDER_LOGOS, NEEDS_DARK_SURFACE_ICONS } from '@/features/providers/brandLogos';
import { CredentialModelCard } from './CredentialModelCard';
import { useModelsCatalog, type OAuthGroup } from './useModelsCatalog';
import type { ProviderCardGroup } from './modelsCatalog';
import { resolveModelDisplayName } from '@/utils/models';
import styles from './ModelsPage.module.scss';

const EMPTY_CATALOG = {
  loading: false,
  error: null,
  models: [],
  fetchedAt: null,
};

type ThemeIconAsset =
  | string
  | { light: string; dark: string }
  | { src: string; darkSrc?: string };

const formatTime = (value: string | null): string => {
  if (!value) return '';
  try {
    return new Date(value).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
};

const matchRow = (rowId: string, alias: string | undefined, query: string): boolean => {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return true;
  const label = (alias ?? '').trim() || resolveModelDisplayName(rowId, null) || rowId;
  return (
    rowId.toLowerCase().includes(normalized) ||
    label.toLowerCase().includes(normalized)
  );
};

/** 36px theme-aware logo chip; dark-stroke artworks sit on a white surface in dark mode. */
const renderGroupLogo = (
  icon: ThemeIconAsset | null,
  needsSurface: boolean,
  fallbackLetter: string
) => {
  if (!icon) {
    return <span className={styles.plogo}>{fallbackLetter}</span>;
  }
  const asset =
    typeof icon === 'string'
      ? { src: icon }
      : 'src' in icon
        ? { src: icon.src, darkSrc: icon.darkSrc }
        : { src: icon.light, darkSrc: icon.dark };
  if (!asset.darkSrc) {
    return (
      <span className={needsSurface ? `${styles.plogo} ${styles.plogoSurface}` : styles.plogo}>
        <img src={asset.src} alt="" aria-hidden="true" />
      </span>
    );
  }
  return (
    <span className={styles.plogo}>
      <img src={asset.src} alt="" aria-hidden="true" className={styles.logoLight} />
      <img src={asset.darkSrc} alt="" aria-hidden="true" className={styles.logoDark} />
    </span>
  );
};

export function ModelsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const catalog = useModelsCatalog();
  useHeaderRefresh(catalog.refetch);

  const [query, setQuery] = useState('');
  const [openProviderGroups, setOpenProviderGroups] = useState<Set<string>>(new Set());
  const [openOauthGroups, setOpenOauthGroups] = useState<Set<string>>(new Set());
  const [groupFetching, setGroupFetching] = useState<Set<string>>(new Set());

  const toggleProviderGroup = (groupKey: string) => {
    setOpenProviderGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupKey)) next.delete(groupKey);
      else next.add(groupKey);
      return next;
    });
  };

  const toggleOauthGroup = (group: OAuthGroup) => {
    const key = group.providerKey;
    const isOpen = openOauthGroups.has(key);
    setOpenOauthGroups((prev) => {
      const next = new Set(prev);
      if (isOpen) next.delete(key);
      else next.add(key);
      return next;
    });
    if (!isOpen) void catalog.ensureOAuthProviderData(group);
  };

  /** Fetches the upstream catalog of every credential behind one provider row. */
  const fetchProviderGroup = async (group: ProviderCardGroup) => {
    if (groupFetching.has(group.id)) return;
    setGroupFetching((prev) => {
      const next = new Set(prev);
      next.add(group.id);
      return next;
    });
    try {
      await Promise.allSettled(group.cards.map((card) => catalog.fetchCatalog(card, true)));
    } finally {
      setGroupFetching((prev) => {
        const next = new Set(prev);
        next.delete(group.id);
        return next;
      });
    }
  };

  /** Master toggle: turns every model of the provider row on or off. */
  const toggleGroupAll = async (group: ProviderCardGroup, nextAllEnabled: boolean) => {
    for (const card of group.cards) {
      await catalog.toggleAllModels(card, nextAllEnabled);
    }
  };

  const providerGroupSection = (groupKey: string) => {
    const group = catalog.groups.find((candidate) => candidate.id === groupKey);
    if (!group) return null;
    const logo = PROVIDER_LOGOS[group.brand];
    const isOpen = openProviderGroups.has(group.id);
    const rows = group.cards.flatMap((card) => catalog.rowsByCard.get(card.id) ?? []);
    const matchesQuery = query.trim()
      ? rows.some((row) => matchRow(row.id, row.alias, query))
      : true;
    if (!matchesQuery) return null;

    const onCount = rows.filter((row) => !row.excluded).length;
    const offCount = rows.length - onCount;
    const anyOn = onCount > 0;
    const single = group.cards.length === 1 ? group.cards[0] : null;
    const displayName =
      single && group.id.startsWith('openai:') ? single.title : t(`providersPage.providerNames.${group.brand}`);
    const suffix =
      group.cards.length > 1 ? t('models_page.credentials_count', { count: group.cards.length }) : '';
    const bulkBusy = group.cards.some((card) => catalog.bulkKeys.has(card.id));

    const discoveryCards = group.cards.filter((card) => card.discovery);
    const supportsFreeOnly = group.cards.some(
      (card) => card.discovery?.brand === 'openaiCompatibility' && card.groupKey !== 'opencodeFree'
    );
    const freeOnlyCard = group.cards.find(
      (card) => card.discovery?.brand === 'openaiCompatibility' && card.groupKey !== 'opencodeFree'
    );
    const freeOnly = freeOnlyCard ? (catalog.freeOnlyFlags[freeOnlyCard.id] ?? false) : false;
    const singleCatalog = single ? (catalog.displayCatalogs[single.id] ?? EMPTY_CATALOG) : null;
    const anyFetchBusy = groupFetching.size > 0 || catalog.fetchAllState.active;

    const toggleFreeOnly = () => {
      if (!freeOnlyCard) return;
      const next = !freeOnly;
      for (const card of group.cards) catalog.setCardFreeOnly(card.id, next);
    };

    return (
      <div key={group.id} className={styles.providerCard}>
        <div
          className={styles.providerHead}
          role="button"
          tabIndex={0}
          aria-expanded={isOpen}
          onClick={() => toggleProviderGroup(group.id)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              toggleProviderGroup(group.id);
            }
          }}
        >
          {renderGroupLogo(
            logo,
            NEEDS_DARK_SURFACE_ICONS.has(group.brand),
            displayName.charAt(0).toUpperCase()
          )}
          <span className={styles.providerInfo}>
            <span className={styles.providerName}>{displayName}</span>
            <span className={styles.providerStatus}>
              <span className={styles.statusDotOn} />
              {t('models_page.count_on', { count: onCount })}
              <span className={styles.statusSep}>·</span>
              <span className={styles.statusDotOff} />
              {t('models_page.count_off', { count: offCount })}
              {suffix ? (
                <>
                  <span className={styles.statusSep}>·</span>
                  <span>{suffix}</span>
                </>
              ) : null}
            </span>
          </span>
          <span className={styles.providerRight} onClick={(event) => event.stopPropagation()}>
            <ToggleSwitch
              checked={anyOn}
              disabled={rows.length === 0 || bulkBusy}
              onChange={(value) => void toggleGroupAll(group, value)}
              ariaLabel={t('models_page.toggle_all', { name: displayName })}
            />
            <IconChevronDown
              size={16}
              className={isOpen ? `${styles.chev} ${styles.chevOpen}` : styles.chev}
            />
          </span>
        </div>
        <div className={styles.panelWrap} data-open={isOpen}>
          <div className={styles.panelInner}>
            <div className={styles.panel}>
              <div className={styles.panelToolbar}>
                {discoveryCards.length > 0 ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void fetchProviderGroup(group)}
                    loading={groupFetching.has(group.id)}
                    disabled={anyFetchBusy}
                  >
                    {t('models_page.fetch')}
                  </Button>
                ) : (
                  <span className={styles.noDiscovery}>{t('models_page.no_discovery')}</span>
                )}
                {group.id === 'opencodeFree' ? (
                  <span className={styles.pinnedTag}>{t('models_page.pinned_free_note')}</span>
                ) : supportsFreeOnly ? (
                  <Button
                    variant={freeOnly ? 'primary' : 'secondary'}
                    size="sm"
                    onClick={toggleFreeOnly}
                    disabled={discoveryCards.length === 0}
                    aria-pressed={freeOnly}
                    aria-label={t('providersPage.discovery.fetchFreeOnly')}
                  >
                    {t('providersPage.discovery.fetchFreeOnly')}
                  </Button>
                ) : null}
                {singleCatalog?.fetchedAt && !singleCatalog.loading ? (
                  <span className={styles.catalogMeta}>
                    {t('models_page.catalog_fetched', {
                      count: singleCatalog.models.length,
                      time: formatTime(singleCatalog.fetchedAt),
                    })}
                  </span>
                ) : null}
                {singleCatalog?.error && !singleCatalog.loading ? (
                  <span className={styles.catalogError} role="status">
                    <IconAlertTriangle size={14} />
                    {singleCatalog.error}
                  </span>
                ) : null}
              </div>
              {group.cards.map((card) => (
                <CredentialModelCard
                  key={card.id}
                  card={card}
                  rows={catalog.rowsByCard.get(card.id) ?? []}
                  catalog={catalog.displayCatalogs[card.id] ?? EMPTY_CATALOG}
                  togglingKeys={catalog.togglingKeys}
                  query={query}
                  showHeader={!single}
                  onToggle={catalog.toggleModel}
                />
              ))}
            </div>
          </div>
        </div>
      </div>
    );
  };

  const oauthGroupSection = (group: OAuthGroup) => {
    const isOpen = openOauthGroups.has(group.providerKey);
    const channelState = catalog.channelCatalogs[group.providerKey];
    const card = group.cards[0];
    const rows = card ? (catalog.rowsByCard.get(card.id) ?? []) : [];
    const onCount = rows.filter((row) => !row.excluded).length;
    const offCount = rows.length - onCount;
    const anyOn = onCount > 0;
    const bulkBusy = card ? catalog.bulkKeys.has(card.id) : false;

    return (
      <div key={`oauth-${group.providerKey}`} className={styles.providerCard}>
        <div
          className={styles.providerHead}
          role="button"
          tabIndex={0}
          aria-expanded={isOpen}
          onClick={() => toggleOauthGroup(group)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              toggleOauthGroup(group);
            }
          }}
        >
          {renderGroupLogo(
            AUTH_FILE_ICONS[group.providerKey] ?? null,
            NEEDS_DARK_SURFACE_ICONS.has(group.providerKey),
            group.providerKey.charAt(0).toUpperCase()
          )}
          <span className={styles.providerInfo}>
            <span className={styles.providerName}>{getTypeLabel(t, group.providerKey)}</span>
            <span className={styles.providerStatus}>
              <span className={styles.statusDotOn} />
              {t('models_page.count_on', { count: onCount })}
              <span className={styles.statusSep}>·</span>
              <span className={styles.statusDotOff} />
              {t('models_page.count_off', { count: offCount })}
              <span className={styles.statusSep}>·</span>
              <span>{t('models_page.accounts_count', { count: group.files.length })}</span>
            </span>
          </span>
          <span className={styles.providerRight} onClick={(event) => event.stopPropagation()}>
            {card ? (
              <ToggleSwitch
                checked={anyOn}
                disabled={rows.length === 0 || bulkBusy}
                onChange={(value) => void catalog.toggleAllModels(card, value)}
                ariaLabel={t('models_page.toggle_all', { name: getTypeLabel(t, group.providerKey) })}
              />
            ) : null}
            <IconChevronDown
              size={16}
              className={isOpen ? `${styles.chev} ${styles.chevOpen}` : styles.chev}
            />
          </span>
        </div>
        <div className={styles.panelWrap} data-open={isOpen}>
          <div className={styles.panelInner}>
            <div className={styles.panel}>
              <div className={styles.panelToolbar}>
                <Button variant="ghost" size="sm" onClick={() => void catalog.refreshOAuthGroup(group)}>
                  <IconRefreshCw size={14} />
                  {t('models_page.oauth_group_refresh')}
                </Button>
              </div>
                {group.cards.map((cardItem) => (
                  <CredentialModelCard
                    key={cardItem.id}
                    card={cardItem}
                    rows={catalog.rowsByCard.get(cardItem.id) ?? []}
                    togglingKeys={catalog.togglingKeys}
                    query={query}
                    channelState={channelState}
                    globalRulesPending={!catalog.globalRulesLoaded}
                    showHeader={group.cards.length > 1}
                    onToggle={catalog.toggleModel}
                    onRetryFile={() => void catalog.refreshOAuthGroup(group)}
                    onOpenGlobalRules={() => navigate('/auth-files/oauth-excluded')}
                  />
                ))}
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <h1 className={styles.title}>{t('models_page.title')}</h1>
        <div className={styles.headerActions}>
          <div className={styles.searchWrap}>
            <IconSearch size={14} className={styles.searchIcon} />
            <Input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('models_page.search_placeholder')}
              aria-label={t('models_page.search_placeholder')}
              className={styles.searchInput}
            />
          </div>
        </div>
      </header>

      {catalog.errorMessage ? (
        <div className={styles.errorBox} role="alert">
          <IconAlertTriangle size={16} />
          {catalog.errorMessage}
          <Button variant="ghost" onClick={() => void catalog.refetch()}>
            {t('models_page.retry')}
          </Button>
        </div>
      ) : null}

      {catalog.isPending ? (
        <div className={styles.skeletonBlock}>
          <Skeleton height={62} />
          <Skeleton height={62} />
          <Skeleton height={62} />
        </div>
      ) : (
        <>
          <section className={styles.section}>
            <h2 className={styles.sectionTitle}>{t('models_page.section_providers')}</h2>
            {catalog.groups.length === 0 ? (
              <div className={styles.emptySection}>{t('models_page.no_providers')}</div>
            ) : (
              catalog.groups.map((group) => providerGroupSection(group.id))
            )}
          </section>

          <section className={styles.section}>
            <h2 className={styles.sectionTitle}>{t('models_page.section_oauth')}</h2>
            {catalog.oauthError ? (
              <div className={styles.errorBox} role="alert">
                <IconAlertTriangle size={16} />
                {catalog.oauthError}
              </div>
            ) : null}
            {catalog.oauthGroups.length === 0 ? (
              <div className={styles.emptySection}>{t('models_page.no_oauth_files')}</div>
            ) : (
              catalog.oauthGroups.map((group) => oauthGroupSection(group))
            )}
            <div className={styles.globalHint}>
              <IconLock size={12} />
              {t('models_page.catalog_note')}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
