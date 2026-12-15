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

/* ── statistics ───────────────────────────────────────────────────────── */

/**
 * `1 250 000` → `1,25 млн`, `950 000` → `950 тыс`. For chart axes, where a full
 * figure with its currency would crowd the ticks into each other. Tooltips and
 * tables still use `formatMoney`, so the exact number is always one hover away.
 */
export function formatMoneyShort(amount: number): string {
  const abs = Math.abs(amount);
  const sign = amount < 0 ? '−' : '';
  const fmt = (n: number) =>
    n.toLocaleString('ru-RU', { maximumFractionDigits: 2 }).replace(GROUP_SEPARATOR, ' ');
  if (abs >= 1_000_000_000) return `${sign}${fmt(abs / 1_000_000_000)} млрд`;
  if (abs >= 1_000_000) return `${sign}${fmt(abs / 1_000_000)} млн`;
  if (abs >= 1_000) return `${sign}${fmt(Math.round(abs / 1_000))} тыс`;
  return `${sign}${fmt(Math.round(abs))}`;
}

/** `12.5` → `12,5 %`. The API sends percentages as 0–100, not 0–1. */
export function formatPercent(value: number): string {
  return `${value.toLocaleString('ru-RU', { maximumFractionDigits: 1 })} %`;
}

/**
 * `12.5` → `+12,5 %`; `null` → `—`. The API answers `null` when the previous
 * period was zero, and "+100 %" would be a number invented to fill the space.
 */
export function formatDelta(value: number | null): string {
  if (value === null) return '—';
  const sign = value > 0 ? '+' : value < 0 ? '−' : '';
  return `${sign}${formatPercent(Math.abs(value))}`;
}

/** An ISO timestamp → `14 мар. 2026, 15:42`, in the viewer's local time. */
export function formatDateTime(iso: string): string {
  if (!iso) return '';
  return new Date(iso).toLocaleString('ru-RU', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * A chart bucket's label: `14 мар`, `нед. 10 мар`, `мар 2026`.
 *
 * The API labels a bucket by its *start* — the Monday of a week, the 1st of a
 * month — even when the requested period begins later. Clamping to `periodFrom`
 * keeps the first label from naming a day the user never asked about.
 */
export function formatBucket(
  iso: IsoDate,
  granularity: 'day' | 'week' | 'month',
  periodFrom?: IsoDate,
): string {
  const shown = periodFrom && iso < periodFrom ? periodFrom : iso;
  const date = new Date(`${shown}T00:00:00`);
  const short = (d: Date) =>
    d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }).replace('.', '');
  if (granularity === 'month') {
    return date
      .toLocaleDateString('ru-RU', { month: 'short', year: 'numeric' })
      .replace(/\./g, '')
      .replace(/\s*г$/, '');
  }
  if (granularity === 'week') return `нед. ${short(date)}`;
  return short(date);
}
