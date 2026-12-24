import { convertDistance } from '../utils/MeasurementUtils';
import { readQualifiedSqlIdentifier, tokenizeSqlStatement } from '../utils/SQLParsingUtils';
import type { SqlParameter } from './QueryValues';

export const KM_PER_MILE = 1.609344;
export const EARTH_RADIUS_KM = 6371;

export function radiusKm(radius: unknown, unit: 'km' | 'mi' = 'km'): number | null {
  const km = typeof radius === 'number' ? radius * (unit === 'mi' ? KM_PER_MILE : 1) : convertDistance(radius, 'km', unit);

  return km !== null && Number.isFinite(km) && km >= 0 ? km : null;
}

export function validPoint(lat: number, lng: number): boolean {
  return typeof lat === 'number' && typeof lng === 'number' && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
}

function bounds(y: string, x: string, lat: number, lng: number, km: number): string {
  const deg = 180 / Math.PI;
  const angle = km / EARTH_RADIUS_KM + 1e-10;
  const dy = angle * deg;
  const latitude = `${y} BETWEEN ${lat - dy} AND ${lat + dy}`;

  if (Math.abs(lat) + dy >= 90) return latitude;
  const dx = Math.asin(Math.min(1, Math.sin(angle) / Math.cos(lat / deg))) * deg;
  const west = lng - dx;
  const east = lng + dx;

  if (west <= -180 || east >= 180) {
    return `${latitude} AND (${x} >= ${west <= -180 ? west + 360 : west} OR ${x} <= ${east >= 180 ? east - 360 : east})`;
  }

  return `${latitude} AND ${x} BETWEEN ${west} AND ${east}`;
}

export function expandRadiusFilters(sql: string, params: readonly SqlParameter[]): string {
  if (!/\bgeo_within_radius(?:_km|_mi)?\b/i.test(sql)) return sql;
  const tokens = tokenizeSqlStatement(sql);
  const values = new Map<number, SqlParameter>();

  for (const token of tokens) {
    if (token.kind !== 'parameter') continue;
    if (token.value !== '?') return sql;
    values.set(token.start, params[values.size]);
  }

  let output = '';
  let offset = 0;

  for (let i = 1; i < tokens.length; i++) {
    const fn = tokens[i];

    if (fn.kind !== 'word' || !/^GEO_WITHIN_RADIUS(?:_KM|_MI)?$/.test(fn.value) || tokens[i + 1]?.value !== '(') continue;
    let previous = i - 1;

    while (tokens[previous]?.value === '(') previous--;
    if (!['WHERE', 'AND', 'OR', 'ON'].includes(tokens[previous]?.value)) continue;
    let cursor = i + 2;
    const column = () => {
      const start = tokens[cursor]?.start;
      const id = readQualifiedSqlIdentifier(sql, tokens, cursor);

      if (!id || tokens[id.next]?.value !== ',') return null;
      cursor = id.next + 1;

      return sql.slice(start, tokens[id.next - 1].end);
    };
    const y = column();
    const x = column();

    if (!y || !x) continue;

    const constant = () => {
      const token = tokens[cursor++];

      if (token?.kind === 'parameter') return values.get(token.start);
      if (token?.kind === 'literal') return token.value.slice(1, -1);
      const signed = token?.value === '-' || token?.value === '+';
      const number = signed ? tokens[cursor++] : token;

      if (number?.kind !== 'number' || /^0x/i.test(number.value)) return null;

      return Number(number.value) * (token.value === '-' ? -1 : 1);
    };
    const lat = constant();

    if (tokens[cursor++]?.value !== ',') continue;
    const lng = constant();

    if (tokens[cursor++]?.value !== ',') continue;
    const km = radiusKm(constant(), fn.value.endsWith('_MI') ? 'mi' : 'km');
    const end = tokens[cursor];

    if (end?.value !== ')' || km === null || typeof lat !== 'number' || typeof lng !== 'number' || !validPoint(lat, lng)) continue;
    output += sql.slice(offset, fn.start) + '(' + bounds(y, x, lat, lng, km) + ' AND ' + sql.slice(fn.start, end.end) + ')';
    offset = end.end;
    i = cursor;
  }

  return output + sql.slice(offset);
}
