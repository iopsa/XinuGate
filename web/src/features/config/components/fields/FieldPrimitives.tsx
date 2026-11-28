import {
  Children,
  cloneElement,
  Fragment,
  isValidElement,
  useId,
  type InputHTMLAttributes,
  type ReactElement,
  type ReactNode,
} from 'react';
import { Select, type SelectOption } from '@/components/ui/Select';
import { ToggleSwitch } from '@/components/ui/ToggleSwitch';
import { InfoTip } from '@/components/ui/Tooltip';
import { configFieldDomId } from '../../searchIndex';
import { resolveRowSpans } from './rowSpans';
import styles from './Field.module.scss';

/**  classuseFieldJump / */
export const FIELD_HIGHLIGHT_CLASS: string = styles.fieldHighlightActive;

/**
 *  class :global(.input/.form-group/...) 
 * SectionCard  Modal 
 */
export const FIELDS_ROOT_CLASS: string = styles.fieldsRoot;

const cx = (...classes: Array<string | false | undefined>) => classes.filter(Boolean).join(' ');

/* ======================================================================
    /  /  / ——
   + InfoTip+ 
    SettingList + 

   description / hint InfoTip 
    DOM  aria-describedby 
    keepDescriptionVisible / keepHintVisible
    aside InfoTip aria-describedby
   
   ====================================================================== */

/**  InfoTip + keepVisible  */
function DescriptionText({
  id,
  className,
  keepVisible,
  children,
}: {
  id?: string;
  className?: string;
  keepVisible: boolean;
  children: ReactNode;
}) {
  return (
    <div id={id} className={cx(className, !keepVisible && 'visually-hidden-focusable')}>
      {children}
    </div>
  );
}

type SettingCopy = {
  /** DOM id  configFieldDomId */
  fieldId: string;
  label: string;
  /**
   *  InfoTip /  / 
   *  aria-describedby 
   */
  description?: ReactNode;
  /**
   *  description  InfoTip
   * 
   */
  keepDescriptionVisible?: boolean;
  /**
   *  URL 
   *  InfoTip aria-describedby
   */
  aside?: ReactNode;
  error?: string;
  /**
   * Non-blocking warning shown under the description (e.g. "requires a
   * gateway restart"). Rendered in the warning colour, unlike `error`.
   */
  warning?: ReactNode;
  /**
   * —— URL
   *  SettingList 
   */
  wide?: boolean;
};

type SettingIds = { controlId: string; labelId: string; hintId: string; errorId: string };

function useSettingIds(fieldId: string): SettingIds {
  const controlId = useId();
  return {
    controlId,
    labelId: `${controlId}-${fieldId}-label`,
    hintId: `${controlId}-hint`,
    errorId: `${controlId}-error`,
  };
}

function describedBy(ids: SettingIds, description: ReactNode, error?: string) {
  return (
    [error ? ids.errorId : '', description ? ids.hintId : ''].filter(Boolean).join(' ') || undefined
  );
}

type RowKind = 'toggle' | 'input' | 'block';
type ControlSize = 'sm' | 'md' | 'lg';

function SettingRow({
  fieldId,
  label,
  description,
  keepDescriptionVisible = false,
  aside,
  error,
  warning,
  wide,
  ids,
  kind,
  size,
  labelFor,
  control,
}: SettingCopy & {
  ids: SettingIds;
  kind: RowKind;
  size?: ControlSize;
  /**  <label htmlFor> */
  labelFor?: string;
  control: ReactNode;
}) {
  return (
    <div
      id={configFieldDomId(fieldId)}
      className={cx(
        styles.row,
        kind === 'toggle' && styles.rowToggle,
        kind === 'block' && styles.rowBlock,
        size && styles[`size_${size}`],
        (wide || kind === 'block') && styles.rowWide
      )}
    >
      <div className={styles.rowCopy}>
        <div className={styles.rowLabelLine}>
          {labelFor ? (
            <label id={ids.labelId} htmlFor={labelFor} className={styles.rowLabel}>
              {label}
            </label>
          ) : (
            <span id={ids.labelId} className={styles.rowLabel}>
              {label}
            </span>
          )}
          {description && !keepDescriptionVisible ? (
            <InfoTip content={description} label={label} descriptionId={ids.hintId} />
          ) : null}
        </div>
        {description ? (
          <DescriptionText
            id={ids.hintId}
            className={styles.rowDescription}
            keepVisible={keepDescriptionVisible}
          >
            {description}
          </DescriptionText>
        ) : null}
        {aside ? <div className={styles.rowAside}>{aside}</div> : null}
        {warning ? <div className={styles.rowWarning}>{warning}</div> : null}
        {error ? (
          <div id={ids.errorId} className={styles.rowError}>
            {error}
          </div>
        ) : null}
      </div>
      <div className={styles.rowControl}>{control}</div>
    </div>
  );
}

export function ToggleSetting({
  checked,
  disabled,
  onChange,
  ...copy
}: Omit<SettingCopy, 'error'> & {
  checked: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  const ids = useSettingIds(copy.fieldId);
  return (
    <SettingRow
      {...copy}
      ids={ids}
      kind="toggle"
      labelFor={ids.controlId}
      control={
        <ToggleSwitch
          id={ids.controlId}
          checked={checked}
          disabled={disabled}
          onChange={onChange}
          ariaDescribedBy={describedBy(ids, copy.description)}
        />
      }
    />
  );
}

type NativeInputProps = Pick<
  InputHTMLAttributes<HTMLInputElement>,
  'type' | 'placeholder' | 'min' | 'max' | 'autoComplete'
>;

export function TextSetting({
  value,
  disabled,
  onChange,
  size = 'md',
  adornment,
  type = 'text',
  placeholder,
  min,
  max,
  autoComplete,
  ...copy
}: SettingCopy &
  NativeInputProps & {
    value: string;
    disabled?: boolean;
    onChange: (value: string) => void;
    /** sm =  / md = lg = URLUA  */
    size?: ControlSize;
    /**  keepalive  0  */
    adornment?: ReactNode;
  }) {
  const ids = useSettingIds(copy.fieldId);
  return (
    <SettingRow
      {...copy}
      ids={ids}
      kind="input"
      size={size}
      labelFor={ids.controlId}
      control={
        <>
          <input
            id={ids.controlId}
            className={cx('input', adornment ? styles.inputWithAdornment : undefined)}
            type={type}
            value={value}
            placeholder={placeholder}
            min={min}
            max={max}
            autoComplete={autoComplete}
            spellCheck={false}
            disabled={disabled}
            aria-invalid={Boolean(copy.error)}
            aria-describedby={describedBy(ids, copy.description, copy.error)}
            onChange={(event) => onChange(event.target.value)}
          />
          {adornment ? <span className={styles.adornment}>{adornment}</span> : null}
        </>
      }
    />
  );
}

export function SelectSetting<T extends string>({
  value,
  options,
  disabled,
  onChange,
  size = 'md',
  ...copy
}: SettingCopy & {
  value: T;
  options: ReadonlyArray<SelectOption & { value: T }>;
  disabled?: boolean;
  onChange: (value: T) => void;
  size?: ControlSize;
}) {
  const ids = useSettingIds(copy.fieldId);
  return (
    <SettingRow
      {...copy}
      ids={ids}
      kind="input"
      size={size}
      labelFor={ids.controlId}
      control={
        <Select
          id={ids.controlId}
          className={styles.selectControl}
          fullWidth
          value={value}
          options={options}
          disabled={disabled}
          ariaLabelledBy={ids.labelId}
          ariaDescribedBy={describedBy(ids, copy.description, copy.error)}
          ariaInvalid={copy.error ? true : undefined}
          onChange={(next) => onChange(next as T)}
        />
      }
    />
  );
}

export type BlockSettingA11y = { describedBy?: string; invalid: boolean };

/**
 * ICE 
 *  role="group"/
 * children  describedBy 
 */
export function BlockSetting({
  children,
  ...copy
}: Omit<SettingCopy, 'wide'> & {
  children: ReactNode | ((a11y: BlockSettingA11y) => ReactNode);
}) {
  const ids = useSettingIds(copy.fieldId);
  const a11y = {
    describedBy: describedBy(ids, copy.description, copy.error),
    invalid: Boolean(copy.error),
  };
  return (
    <SettingRow
      {...copy}
      ids={ids}
      kind="block"
      control={
        <div
          role="group"
          aria-labelledby={ids.labelId}
          aria-describedby={a11y.describedBy}
          aria-invalid={a11y.invalid || undefined}
        >
          {typeof children === 'function' ? children(a11y) : children}
        </div>
      }
    />
  );
}

/**  API  */
export function SettingCell({ fieldId, children }: { fieldId: string; children: ReactNode }) {
  return (
    <div id={configFieldDomId(fieldId)} className={cx(styles.row, styles.rowCell, styles.rowWide)}>
      {children}
    </div>
  );
}

type RowElement = ReactElement<{ wide?: boolean; children?: ReactNode }>;

/**  Fragment TLS / key  */
function flattenRows(children: ReactNode, prefix = ''): RowElement[] {
  return Children.toArray(children).flatMap((child) => {
    if (!isValidElement<{ wide?: boolean; children?: ReactNode }>(child)) return [];
    if (child.type === Fragment) {
      return flattenRows(child.props.children, `${prefix}${String(child.key)}/`);
    }
    return [prefix ? cloneElement(child, { key: `${prefix}${String(child.key)}` }) : child];
  });
}

const isFullRow = (row: RowElement) =>
  row.type === BlockSetting || row.type === SettingCell || Boolean(row.props.wide);

/**
 *  + 
 * /
 *  props.wide BlockSetting / SettingCell 
 *  wide
 */
export function SettingList({
  title,
  description,
  keepDescriptionVisible = false,
  children,
}: {
  title?: string;
  /**  InfoTip title  */
  description?: ReactNode;
  /**  */
  keepDescriptionVisible?: boolean;
  children: ReactNode;
}) {
  const rows = flattenRows(children);
  const spans = resolveRowSpans(rows.map(isFullRow));
  // 
  const Group = title ? 'section' : 'div';
  return (
    <Group className={styles.group}>
      {title ? (
        <header className={styles.groupHeader}>
          <div className={styles.groupTitleLine}>
            <h3 className={styles.groupTitle}>{title}</h3>
            {description && !keepDescriptionVisible ? (
              <InfoTip content={description} label={title} />
            ) : null}
          </div>
          {description && keepDescriptionVisible ? (
            <p className={styles.groupDescription}>{description}</p>
          ) : null}
        </header>
      ) : null}
      <div className={styles.list}>
        {rows.map((row, index) =>
          spans[index] && !isFullRow(row) ? cloneElement(row, { wide: true }) : row
        )}
      </div>
    </Group>
  );
}

/* ----------  ---------- */

export function FieldGrid({ children }: { children: ReactNode }) {
  return <div className={styles.fieldGrid}>{children}</div>;
}

export function FieldStack({ children }: { children: ReactNode }) {
  return <div className={styles.fieldStack}>{children}</div>;
}

// Stable, stateless anchor around a searchable block that is not a setting row
// (payload rule groups). Search jumps target its DOM id and pulse-highlight it.
export function FieldAnchor({ fieldId, children }: { fieldId: string; children: ReactNode }) {
  return (
    <div id={configFieldDomId(fieldId)} className={styles.fieldAnchor}>
      {children}
    </div>
  );
}

/**  id  aria-describedby  */
export function FieldHint({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <div id={id} className={styles.fieldHint}>
      {children}
    </div>
  );
}

/**
 * 
 * hint  InfoTip hintId 
 *  aria-describedbykeepHintVisible 
 */
export function FieldShell({
  label,
  labelId,
  htmlFor,
  hint,
  hintId,
  keepHintVisible = false,
  error,
  errorId,
  children,
}: {
  label: string;
  labelId?: string;
  htmlFor?: string;
  hint?: string;
  hintId?: string;
  /**  hint  InfoTip */
  keepHintVisible?: boolean;
  error?: string;
  errorId?: string;
  children: ReactNode;
}) {
  return (
    <div className={styles.fieldShell}>
      <div className={styles.fieldLabelLine}>
        <label id={labelId} htmlFor={htmlFor} className={styles.fieldLabel}>
          {label}
        </label>
        {hint && !keepHintVisible ? (
          <InfoTip content={hint} label={label} descriptionId={hintId} />
        ) : null}
      </div>
      {children}
      {error ? (
        <div id={errorId} className="error-box">
          {error}
        </div>
      ) : null}
      {hint && (keepHintVisible || hintId) ? (
        <DescriptionText id={hintId} className={styles.fieldHint} keepVisible={keepHintVisible}>
          {hint}
        </DescriptionText>
      ) : null}
    </div>
  );
}
