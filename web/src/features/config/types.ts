import type { VisualConfigValidationErrors, VisualConfigValues } from '@/types/visualConfig';

/**  useVisualConfig  +  onChange */
export type ConfigSectionProps = {
  values: VisualConfigValues;
  validationErrors?: VisualConfigValidationErrors;
  disabled: boolean;
  /**  truetab  */
  animateIn?: boolean;
  onChange: (patch: Partial<VisualConfigValues>) => void;
};
