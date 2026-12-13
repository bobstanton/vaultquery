const MS = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 } as const;

const DURATION_UNITS: ReadonlyArray<readonly [RegExp, number]> = [
  [/^(?:s|sec|secs|second|seconds)$/, MS.s],
  [/^(?:m|min|mins|minute|minutes)$/, MS.m],
  [/^(?:h|hr|hrs|hour|hours)$/, MS.h],
  [/^(?:d|day|days)$/, MS.d],
  [/^(?:w|wk|wks|week|weeks)$/, MS.w],
];

const DURATION_PATTERN = /^(\d+(?:\.\d+)?)\s*([a-z]+)$/;

export function parseDuration(token: string): number | null {
  const match = token.match(DURATION_PATTERN);

  if (!match) return null;

  const amount = Number(match[1]);

  if (!Number.isFinite(amount) || amount < 0) return null;

  for (const [pattern, unitMs] of DURATION_UNITS) {
    if (pattern.test(match[2])) return amount * unitMs;
  }

  return null;
}
