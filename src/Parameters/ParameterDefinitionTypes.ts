export interface ParameterRange {
  min: number;
  max: number;
}

export type ParameterValue = number | string | boolean | string[] | ParameterRange;
export type ParameterScale = 'linear' | 'log';

export interface ParameterDefinition {
  readonly name: string;
  readonly type: string;
  readonly control: string;
  readonly label: string;
  readonly defaultValue: ParameterValue;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly scale?: ParameterScale;
  readonly showValue?: boolean;
  readonly width?: string;
  readonly options?: readonly string[];
  readonly rows?: readonly Readonly<Record<string, unknown>>[];
  readonly optionsQuery?: string;
  readonly defaultAll?: boolean;
  readonly defaultFromOptions?: boolean;
  readonly extra: Readonly<Record<string, unknown>>;
}
