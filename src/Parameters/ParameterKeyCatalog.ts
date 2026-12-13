import type { ParameterKeyInfo } from './ParameterTypes';
import type { ParameterRegistry } from './ParameterRegistry';

const BUILTIN_KEYS: readonly ParameterKeyInfo[] = [
  { key: 'name', description: 'Parameter name, referenced as {parameter.name} in the query or any other setting', examples: ['days'] },
  { key: 'type', description: 'Value type; defaults to string' },
  { key: 'control', description: 'Input control; inferred from type when omitted' },
  { key: 'label', description: 'Display label; defaults to the parameter name', examples: ['Days ahead'] },
  { key: 'default', description: 'Initial value. On a list parameter, all selects every option, including options an optionsQuery resolves later', examples: ['all', '7'] },
  { key: 'min', description: 'Minimum for numeric parameters' },
  { key: 'max', description: 'Maximum for numeric parameters' },
  { key: 'step', description: 'Slider or number step for numeric parameters', examples: ['1', '0.5'] },
  { key: 'range', description: 'Shorthand for min, max', examples: ['[0, 100]'] },
  {
    key: 'scale',
    description: 'control: range only. log spaces values by ratio, giving values near min most of the slider',
    choices: ['linear', 'log'],
    choiceDetails: { linear: 'Equal slider length per step', log: 'Equal slider length per tenfold; values near min get most of the slider' },
  },
  { key: 'showValue', description: 'control: range only. false hides the min-max readout beside the slider', choices: ['true', 'false'] },
  { key: 'width', description: 'Fixed lengths size the input; percentages size the parameter relative to the control strip', examples: ['240px', '50%'] },
  { key: 'options', description: 'Allowed values for enum and list parameters; suggestions for combobox', examples: ['[a, b, c]'] },
  { key: 'optionsQuery', description: 'First SQL column supplies choices or numeric range limits; may reference earlier parameters' },
];

export function parameterKeys(registry: ParameterRegistry): ParameterKeyInfo[] {
  const named: Record<string, readonly string[]> = { type: registry.typeNames(), control: registry.controlNames() };
  const builtins = BUILTIN_KEYS.map(key => named[key.key] ? { ...key, choices: named[key.key] } : key);
  const registered = [...registry.keyExtensions()].map(({ key, description, apply, choices, choiceDetails, examples }) => ({ key, description, apply, choices, choiceDetails, examples }));

  return [...builtins, ...registered];
}
