import type { ReactNode } from 'react';

import { CATEGORY_COLORS, OTHER_COLOR } from '../../lib/metrics.ts';
import type { SeriesDef, SeriesRow } from './SeriesChart.tsx';

export interface BreakdownItem {
  key: string;
  name: string;
  value: number;
  /** 0–100 as the API sends it. Derived from `total` when absent. */
  sharePct?: number;
  /** Fixed colour, for ordinal scales like debt aging. Otherwise by position. */
  color?: string;
  href?: string;
  /** A second line under a bar: the current debt beside a client's revenue. */
  extra?: ReactNode;
}

/**
 * Colours by position in the response, and kept on the item so a chart-type
 * toggle or a fold into «Прочее» never moves a colour from one name to another.
 */
export function colorize(items: BreakdownItem[]): BreakdownItem[] {
  return items.map((item, index) => ({
    ...item,
    color: item.color ?? CATEGORY_COLORS[index] ?? OTHER_COLOR,
  }));
}

/** Whether every value of every series is zero — an empty period, not a flat one. */
export function allZero(rows: SeriesRow[], series: SeriesDef[]): boolean {
  return rows.every((row) => series.every((s) => !Number(row[s.key])));
}
