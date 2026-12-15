import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import type { IsoDate } from '../../api/types.ts';
import { formatBucket, formatMoney, formatMoneyShort } from '../../lib/format.ts';
import type { Granularity } from '../../lib/period.ts';
import Table, { Row, Td, Th } from '../Table/Table.tsx';
import styles from './charts.module.css';

export type SeriesMark = 'line' | 'area' | 'bar';

export interface SeriesDef {
  key: string;
  label: string;
  color: string;
  /** Shown with «≈»: profit, which rests on an average cost. */
  estimate?: boolean;
  /** Overrides the chart-wide mark, e.g. the net line over cash-flow bars. */
  mark?: SeriesMark;
  /** Bars sharing a stack id are stacked. */
  stackId?: string;
  /**
   * Drawn below zero but reported as the positive amount it is: money going
   * out on a diverging chart. The row must already hold the negated value.
   */
  inverted?: boolean;
}

export type SeriesRow = { bucket: IsoDate } & Record<string, number | string>;

interface ISeriesChart {
  rows: SeriesRow[];
  series: SeriesDef[];
  type: SeriesMark;
  granularity: Granularity;
  periodFrom?: IsoDate;
  ariaLabel: string;
}

const AXIS_TICK = { fill: 'var(--chart-tick)', fontSize: 13 };

/**
 * Money over time, as lines, areas or grouped bars.
 *
 * **One y-axis, always.** Two scales on one plot invent a correlation out of
 * wherever the two zero lines happen to fall; a count of sales belongs on its
 * own tile, not on a second axis here.
 *
 * Areas are not stacked and bars are grouped, not stacked, unless a series asks
 * for it: profit is a part of revenue and stacking one on the other would draw
 * a total that does not exist.
 */
export default function SeriesChart({ rows, series, type, granularity, periodFrom, ariaLabel }: ISeriesChart) {
  const label = (bucket: unknown) => formatBucket(String(bucket), granularity, periodFrom);
  const hasNegative = series.some((s) => s.inverted);
  const lastInStack = new Map<string, string>();
  for (const s of series) if (s.stackId) lastInStack.set(s.stackId, s.key);

  return (
    <div className={styles.plot} role="img" aria-label={ariaLabel}>
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barGap={2} barCategoryGap="20%">
          <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
          <XAxis
            dataKey="bucket"
            tickFormatter={label}
            tick={AXIS_TICK}
            tickLine={false}
            axisLine={{ stroke: 'var(--chart-axis)' }}
            minTickGap={24}
          />
          <YAxis
            tickFormatter={(v: number) => formatMoneyShort(v)}
            tick={AXIS_TICK}
            tickLine={false}
            axisLine={false}
            width={72}
          />
          {hasNegative && <ReferenceLine y={0} stroke="var(--chart-cursor)" />}
          <Tooltip
            cursor={type === 'bar' ? { fill: 'rgba(36, 83, 212, 0.06)' } : { stroke: 'var(--chart-cursor)', strokeDasharray: '3 3' }}
            content={({ active, payload, label: bucket }) => {
              if (!active || !payload || payload.length === 0) return null;
              const row = payload[0]?.payload as SeriesRow | undefined;
              if (!row) return null;
              const entries = series
                .map((s) => ({ s, value: Number(row[s.key] ?? 0) }))
                .sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
              return (
                <div className={styles.tooltip}>
                  <div className={styles.tooltipTitle}>{label(bucket)}</div>
                  {entries.map(({ s, value }) => (
                    <div key={s.key} className={styles.tooltipRow}>
                      <span className={styles.tooltipLabel}>
                        <span aria-hidden className={styles.swatch} style={{ ['--swatch' as string]: s.color, background: s.color }} />
                        {s.label}
                      </span>
                      <span className={styles.tooltipValue}>
                        {s.estimate ? '≈ ' : ''}
                        {formatMoney(s.inverted ? Math.abs(value) : value)}
                      </span>
                    </div>
                  ))}
                </div>
              );
            }}
          />
          {series.map((s) => {
            const mark = s.mark ?? type;
            if (mark === 'bar') {
              const isTop = !s.stackId || lastInStack.get(s.stackId) === s.key;
              const radius: [number, number, number, number] = !isTop
                ? [0, 0, 0, 0]
                : s.inverted
                  ? [0, 0, 4, 4]
                  : [4, 4, 0, 0];
              return (
                <Bar
                  key={s.key}
                  dataKey={s.key}
                  name={s.label}
                  fill={s.color}
                  stackId={s.stackId}
                  radius={radius}
                  maxBarSize={36}
                  isAnimationActive={false}
                />
              );
            }
            if (mark === 'area') {
              return (
                <Area
                  key={s.key}
                  dataKey={s.key}
                  name={s.label}
                  type="linear"
                  stroke={s.color}
                  strokeWidth={2}
                  fill={s.color}
                  fillOpacity={0.12}
                  dot={false}
                  activeDot={{ r: 4, stroke: 'var(--color-surface)', strokeWidth: 2 }}
                  isAnimationActive={false}
                />
              );
            }
            return (
              <Line
                key={s.key}
                dataKey={s.key}
                name={s.label}
                type="linear"
                stroke={s.color}
                strokeWidth={2}
                dot={rows.length === 1 ? { r: 4 } : false}
                activeDot={{ r: 4, stroke: 'var(--color-surface)', strokeWidth: 2 }}
                isAnimationActive={false}
              />
            );
          })}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

interface ISeriesTable {
  rows: SeriesRow[];
  series: SeriesDef[];
  granularity: Granularity;
  periodFrom?: IsoDate;
}

/** The same figures as `SeriesChart`, one row per bucket. */
export function SeriesTable({ rows, series, granularity, periodFrom }: ISeriesTable) {
  return (
    <Table>
      <thead>
        <tr>
          <Th>Период</Th>
          {series.map((s) => (
            <Th key={s.key} numeric>
              {s.label}
            </Th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <Row key={row.bucket}>
            <Td>{formatBucket(row.bucket, granularity, periodFrom)}</Td>
            {series.map((s) => {
              const value = Number(row[s.key] ?? 0);
              return (
                <Td key={s.key} numeric>
                  {s.estimate ? '≈ ' : ''}
                  {formatMoney(s.inverted ? Math.abs(value) : value)}
                </Td>
              );
            })}
          </Row>
        ))}
      </tbody>
    </Table>
  );
}
