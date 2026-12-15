import { z } from 'zod';

import {
  addDays,
  daysInclusive,
  epochDay,
  GRANULARITIES,
  SERIES_METRICS,
  STATS_FILTER_KEYS,
  TOP_ITEM_SORT_KEYS,
  type Granularity,
  type SeriesMetric,
  type StatsFilters,
} from '../domain/stats.ts';
import { toIsoDate } from '../domain/wholesale.ts';
import { idField } from './common.ts';

/** The window a dashboard opens on when the caller names none. */
const DEFAULT_RANGE_DAYS = 30;

/**
 * Up to this many days a series is drawn per day; beyond it, per month.
 *
 * Two months of daily points is about as many bars as a chart can draw legibly,
 * and a year of them is 365 slivers nobody can hover. Week is available but not
 * a default: a week bucket straddles month ends, which is confusing on a range
 * somebody picked as "this quarter".
 */
const DAILY_UP_TO_DAYS = 62;

/**
 * A ceiling, not a suggestion -- the same reasoning as MAX_PAGE_SIZE in
 * ./common.ts. Five years by day is ~1 800 buckets in one JSON response, which
 * is already more than any chart wants; beyond it the request is a mistake or
 * a probe, and a 400 says so.
 */
const MAX_RANGE_DAYS = 5 * 366;

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 50;

/**
 * A real calendar date. The regex alone (what the expense filters use) would
 * pass 2026-02-31, which Postgres then rejects with a 500.
 */
export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, { message: 'Дата должна быть в формате ГГГГ-ММ-ДД' })
  .refine((value) => epochDay(value) !== null, { message: 'Такой даты не существует' });

const limitField = z
  .string()
  .regex(/^\d+$/, { message: 'limit must be a positive integer' })
  .transform(Number)
  .refine((value) => value >= 1 && value <= MAX_LIMIT, {
    message: `limit must be between 1 and ${MAX_LIMIT}`,
  })
  .default(DEFAULT_LIMIT);

/**
 * Resolve the optional pair into a concrete inclusive range.
 *
 * "Today" is the server's local calendar date, built the same way toIsoDate
 * builds every other date this API emits -- so a default range ends on the day
 * the dates on the sales list say it is.
 */
function resolveRange(from: string | undefined, to: string | undefined): { from: string; to: string } {
  const end = to ?? toIsoDate(new Date());
  const start = from ?? addDays(end, -(DEFAULT_RANGE_DAYS - 1));
  return { from: start, to: end };
}

/**
 * `from`/`to` are inclusive on both ends, like every other date filter in this
 * API: "1st to 31st" means the 31st too.
 *
 * Validated as a pair after the defaults are applied, so `?from=` in the future
 * with no `to` is caught as "from after to" rather than silently returning an
 * empty dashboard that reads as "we sold nothing".
 */
const rangeShape = {
  from: isoDate.optional(),
  to: isoDate.optional(),
  granularity: z
    .enum(GRANULARITIES, { message: `granularity must be one of: ${GRANULARITIES.join(', ')}` })
    .optional(),
  limit: limitField,
  sort: z
    .enum(TOP_ITEM_SORT_KEYS, { message: `sort must be one of: ${TOP_ITEM_SORT_KEYS.join(', ')}` })
    .default('revenue'),
  // The four optional narrowings. Shape-checked here; that each names a real
  // record is checked against the database by checkFilters in statsService.ts,
  // which a schema cannot do.
  client_id: idField('client_id').optional(),
  supplier_id: idField('supplier_id').optional(),
  type_id: idField('type_id').optional(),
  staff_id: idField('staff_id').optional(),
};

/** The fields every period query resolves to, whichever endpoint it is for. */
function resolvePeriod(q: {
  from?: string | undefined;
  to?: string | undefined;
  granularity?: Granularity | undefined;
  client_id?: string | undefined;
  supplier_id?: string | undefined;
  type_id?: string | undefined;
  staff_id?: string | undefined;
}): { from: string; to: string; granularity: Granularity; filters: StatsFilters } {
  const range = resolveRange(q.from, q.to);
  const granularity: Granularity =
    q.granularity ?? (daysInclusive(range.from, range.to) <= DAILY_UP_TO_DAYS ? 'day' : 'month');

  // Only the keys that were given, so `requested` in appliedFilters echoes the
  // request rather than four nulls.
  const filters: StatsFilters = {};
  for (const key of STATS_FILTER_KEYS) {
    const value = q[key];
    if (value !== undefined) filters[key] = value;
  }

  return { ...range, granularity, filters };
}

function refinePeriod<T extends z.ZodType<{ from: string; to: string }>>(schema: T) {
  return schema
    .refine((q) => q.from <= q.to, {
      message: 'Дата начала не может быть позже даты окончания',
      path: ['from'],
    })
    .refine((q) => q.from > q.to || daysInclusive(q.from, q.to) <= MAX_RANGE_DAYS, {
      message: 'Период не может быть длиннее пяти лет',
      path: ['from'],
    });
}

export const statsQuery = refinePeriod(
  z.object(rangeShape).transform((q) => ({ ...resolvePeriod(q), limit: q.limit, sort: q.sort })),
);

/**
 * `?metrics=revenue,expenses` -- which series to return, comma separated.
 * Absent or empty means all of them. An unknown name is a 400 naming it rather
 * than being dropped: a chart asked for `revnue` and drawing nothing is a bug
 * nobody would find.
 */
const metricsField = z
  .string()
  .optional()
  .transform((value, ctx): SeriesMetric[] => {
    const names = (value ?? '')
      .split(',')
      .map((name) => name.trim())
      .filter((name) => name.length > 0);
    if (names.length === 0) return [...SERIES_METRICS];

    const unknown = names.filter((name) => !(SERIES_METRICS as readonly string[]).includes(name));
    if (unknown.length > 0) {
      ctx.addIssue({
        code: 'custom',
        message:
          `Неизвестные показатели: ${unknown.join(', ')}. ` +
          `Допустимые: ${SERIES_METRICS.join(', ')}`,
      });
      return z.NEVER;
    }
    // De-duplicated, in the order asked: the order is the legend's.
    return [...new Set(names)] as SeriesMetric[];
  });

export const statsSeriesQuery = refinePeriod(
  z
    .object({ ...rangeShape, metrics: metricsField })
    .transform((q) => ({ ...resolvePeriod(q), metrics: q.metrics })),
);

/** The `?limit=` alone, for the endpoints that are not period-bound. */
export const statsLimitQuery = z.object({ limit: limitField });

export type StatsQuery = z.infer<typeof statsQuery>;
export type StatsSeriesQuery = z.infer<typeof statsSeriesQuery>;
export type StatsLimitQuery = z.infer<typeof statsLimitQuery>;
