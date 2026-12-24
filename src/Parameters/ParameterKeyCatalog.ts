import type { ParameterKeyInfo } from './ParameterTypes';
import type { ParameterRegistry } from './ParameterRegistry';

const BUILTIN_KEYS: readonly ParameterKeyInfo[] = [
  { key: 'name', description: 'Identifier for parameter references in queries and block settings', examples: ['days'], choiceDetails: { days: 'Reference with {parameter.days}' } },
  { key: 'type', description: 'How to interpret the input', choiceDetails: { string: 'Text (default)' } },
  { key: 'control', description: 'How to enter the value' },
  { key: 'label', description: 'Text beside the control', examples: ['Days ahead'] },
  { key: 'default', description: 'Initial selection or input', examples: ['all', '7'], choiceDetails: { all: 'Select every list option', '7': 'Start with a numeric value' } },
  { key: 'min', description: 'Minimum for numeric parameters' },
  { key: 'max', description: 'Maximum for numeric parameters' },
  { key: 'step', description: 'Slider or number step for numeric parameters', examples: ['1', '0.5'] },
  { key: 'range', description: 'Shorthand for min, max', examples: ['[0, 100]'] },
  {
    key: 'scale',
    description: 'How values are spaced along the slider',
    choices: ['linear', 'log'],
    choiceDetails: { linear: 'Equal slider length per step (default)', log: 'Equal ratios, with more room near the minimum' },
  },
  { key: 'showValue', description: 'Display the selected bounds beside the slider', choices: ['true', 'false'], choiceDetails: { true: 'Default' } },
  { key: 'width', description: 'Space reserved for the parameter control', examples: ['240px', '50%'],
    choiceDetails: { '240px': 'Fixed input width in pixels', '50%': 'Half the control strip width' } },
  { key: 'options', description: 'Choices available in the control', examples: ['[a, b, c]'] },
  { key: 'optionsQuery', description: 'Query whose first column supplies choices or range limits. May reference earlier parameters' },
];

export function parameterKeys(registry: ParameterRegistry): ParameterKeyInfo[] {
  const named: Record<string, readonly string[]> = { type: registry.typeNames(), control: registry.controlNames() };
  const builtins = BUILTIN_KEYS.map(key => named[key.key] ? { ...key, choices: named[key.key] } : key);
  const registered = [...registry.keyExtensions()].map(({ key, description, apply, choices, choiceDetails, examples }) => ({ key, description, apply, choices, choiceDetails, examples }));

  return [...builtins, ...registered];
}
