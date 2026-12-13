import { decimalPlaces } from '../utils/ResultFormatUtils';
import type { ParameterDefinition } from './ParameterTypes';

export interface RangeScale {
  min: number;
  max: number;
  input: { min: number; max: number; step: number };
  toInput(value: number): number;
  fromInput(input: number): number;
  format(value: number): string;
}

const LOG_SCALE_RESOLUTION = 1000;

export function createRangeScale(definition: Pick<ParameterDefinition, 'min' | 'max' | 'step' | 'scale'>): RangeScale {
  const min = definition.min ?? 0;
  const max = definition.max ?? 100;
  const step = definition.step ?? 1;
  const format = (value: number): string => value.toFixed(decimalPlaces(step));

  if (definition.scale !== 'log') return { min, max, input: { min, max, step }, toInput: value => value, fromInput: input => input, format };
  const span = Math.log1p((max - min) / step);
  const decimals = Math.max(decimalPlaces(step), decimalPlaces(min));

  return {
    min,
    max,
    input: { min: 0, max: LOG_SCALE_RESOLUTION, step: 1 },
    toInput: value => span > 0 ? Math.round(Math.log1p(Math.max(0, value - min) / step) / span * LOG_SCALE_RESOLUTION) : 0,
    fromInput: input => {
      if (input <= 0 || span <= 0) return min;
      if (input >= LOG_SCALE_RESOLUTION) return max;
      const raw = min + Math.expm1(input / LOG_SCALE_RESOLUTION * span) * step;
      const snapped = Number((min + Math.round((raw - min) / step) * step).toFixed(decimals));

      return Math.min(max, Math.max(min, snapped));
    },
    format,
  };
}

export function snapToStep(ratio: number, min: number, max: number, step: number): number {
  const steps = Math.round(Math.max(0, Math.min(1, ratio)) * (max - min) / step);

  return Number(Math.min(max, min + steps * step).toFixed(decimalPlaces(step)));
}
