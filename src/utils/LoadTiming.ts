export const moduleEvaluationStartedAt = performance.now();

export function elapsedMs(from: number, to = performance.now()): number {
  return Math.round(to - from);
}
