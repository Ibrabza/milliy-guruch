import type { IsoDate } from '../api/types.ts';

/**
 * Period presets for the statistics page, resolved in the browser's calendar.
 *
 * Every preset ends today and is inclusive on both ends, as the API reads it:
 * «30 дней» is today and the 29 days before it, not 30 days *before* today.
 */
export const PRESETS = [
  { value: '7d', label: '7 дней' },
  { value: '30d', label: '30 дней' },
  { value: '90d', label: '90 дней' },
  { value: 'month', label: 'Этот месяц' },
  { value: 'prevMonth', label: 'Прошлый месяц' },
  { value: 'quarter', label: 'Квартал' },
  { value: 'year', label: 'Этот год' },
  { value: 'custom', label: 'Период…' },
] as const;

export type Preset = (typeof PRESETS)[number]['value'];

export function isPreset(value: string | null): value is Preset {
  return PRESETS.some((preset) => preset.value === value);
}

function iso(date: Date): IsoDate {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function daysAgo(now: Date, days: number): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - days);
}

/** The `{ from, to }` a preset stands for today. `custom` has no answer. */
export function resolvePreset(preset: Preset, now = new Date()): { from: IsoDate; to: IsoDate } | null {
  const today = iso(now);
  switch (preset) {
    case '7d':
      return { from: iso(daysAgo(now, 6)), to: today };
    case '30d':
      return { from: iso(daysAgo(now, 29)), to: today };
    case '90d':
      return { from: iso(daysAgo(now, 89)), to: today };
    case 'month':
      return { from: iso(new Date(now.getFullYear(), now.getMonth(), 1)), to: today };
    case 'prevMonth':
      return {
        from: iso(new Date(now.getFullYear(), now.getMonth() - 1, 1)),
        // Day 0 of this month is the last day of the previous one.
        to: iso(new Date(now.getFullYear(), now.getMonth(), 0)),
      };
    case 'quarter': {
      const start = Math.floor(now.getMonth() / 3) * 3;
      return { from: iso(new Date(now.getFullYear(), start, 1)), to: today };
    }
    case 'year':
      return { from: iso(new Date(now.getFullYear(), 0, 1)), to: today };
    case 'custom':
      return null;
  }
}

/** Inclusive day count of a range; 0 for an incomplete or backwards one. */
export function daysInRange(from: IsoDate, to: IsoDate): number {
  if (!from || !to || from > to) return 0;
  const start = new Date(`${from}T00:00:00`).getTime();
  const end = new Date(`${to}T00:00:00`).getTime();
  return Math.round((end - start) / 86_400_000) + 1;
}

export type Granularity = 'day' | 'week' | 'month';

export const GRANULARITIES: { value: Granularity | 'auto'; label: string }[] = [
  { value: 'auto', label: 'Авто' },
  { value: 'day', label: 'По дням' },
  { value: 'week', label: 'По неделям' },
  { value: 'month', label: 'По месяцам' },
];

/**
 * Past a year, one bar per day is a smear of a few hundred hairlines that
 * nobody can read, so the UI refuses it rather than drawing it.
 */
export const MAX_DAYS_BY_DAY = 366;
