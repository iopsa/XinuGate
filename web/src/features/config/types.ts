import type { VisualConfigValidationErrors, VisualConfigValues } from '@/types/visualConfig';

/**  useVisualConfig  +  onChange */
export type ConfigSectionProps = {
  values: VisualConfigValues;
  validationErrors?: VisualConfigValidationErrors;
  disabled: boolean;
  /**  truetab  */
  animateIn?: boolean;
  /** Fields whose current value differs from the loaded baseline. Lets a
   *  section warn per field (e.g. restart required) only while it is dirty. */
  dirtyFields?: ReadonlySet<string>;
  onChange: (patch: Partial<VisualConfigValues>) => void;
};
