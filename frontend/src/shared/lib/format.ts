import type { IsoDate } from '../api/types.ts';

const CURRENCY_SUFFIX = 'сум';

/**
 * ru-RU groups digits with a no-break space, and some engines use the narrow
 * one. Both are swapped for an ordinary space, so a figure copies out of the
 * page as plain text and wraps normally. Written as escapes because the
 * characters themselves are invisible in source.
 */
const GROUP_SEPARATOR = /[\u00a0\u202f]/g;

/** `1234567` → `1 234 567 сум`. */
export function formatMoney(amount: number): string {
  const rounded = Math.round(amount || 0);
  return `${rounded.toLocaleString('ru-RU').replace(GROUP_SEPARATOR, ' ')} ${CURRENCY_SUFFIX}`;
}

/** `2026-07-14` → `14 июл. 2026 г.` */
export function formatDate(iso: IsoDate): string {
  if (!iso) return '';
  // Anchored at midnight so the date is read in local time and never slips a
  // day backwards the way a bare `new Date('2026-07-14')` (UTC) can.
  const date = new Date(`${iso}T00:00:00`);
  return date.toLocaleDateString('ru-RU', { day: '2-digit', month: 'short', year: 'numeric' });
}

/** `3 кг`, `48 000 мл` — a quantity always travels with its unit. */
export function formatQty(qty: number, unit: string): string {
  return `${qty.toLocaleString('ru-RU').replace(GROUP_SEPARATOR, ' ')} ${unit}`;
}

/** Today as `YYYY-MM-DD`, for pre-filling date inputs. */
export function today(): IsoDate {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

/**
 * Reads a number out of a form field. Empty, blank and unparseable all mean
 * zero, which is what every caller here wants — the submit guards check the
 * resulting number rather than the string.
 */
export function parseNumber(raw: string): number {
  const value = Number(raw);
  return Number.isFinite(value) ? value : 0;
}
