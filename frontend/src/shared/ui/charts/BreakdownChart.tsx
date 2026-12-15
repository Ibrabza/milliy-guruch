import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';

import { formatPercent } from '../../lib/format.ts';
import { OTHER_COLOR } from '../../lib/metrics.ts';
import Table, { Row, Td, Th } from '../Table/Table.tsx';
import { colorize, type BreakdownItem } from './chartData.ts';

export type { BreakdownItem } from './chartData.ts';
import styles from './charts.module.css';


/** Past this many slices a donut is a guessing game; the rest fold into «Прочее». */
const MAX_SLICES = 6;

function share(item: BreakdownItem, total: number): number {
  if (item.sharePct !== undefined) return item.sharePct;
  return total > 0 ? (item.value / total) * 100 : 0;
}

function fold(items: BreakdownItem[], total: number): BreakdownItem[] {
  const positive = items.filter((item) => item.value > 0);
  if (positive.length <= MAX_SLICES) return positive;
  const head = positive.slice(0, MAX_SLICES - 1);
  const rest = positive.slice(MAX_SLICES - 1);
  const restValue = rest.reduce((sum, item) => sum + item.value, 0);
  return [
    ...head,
    {
      key: '__other',
      name: `Прочее (${rest.length})`,
      value: restValue,
      sharePct: total > 0 ? (restValue / total) * 100 : 0,
      color: OTHER_COLOR,
    },
  ];
}

interface IDonut {
  items: BreakdownItem[];
  total: number;
  centerLabel: string;
  format: (value: number) => string;
  ariaLabel: string;
}

/** Part-to-whole at a glance, with the figures listed beside it. */
export function Donut({ items, total, centerLabel, format, ariaLabel }: IDonut) {
  const slices = fold(colorize(items), total);

  return (
    <div className={styles.breakdown}>
      <div className={styles.donut} role="img" aria-label={ariaLabel}>
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={slices}
              dataKey="value"
              nameKey="name"
              innerRadius="62%"
              outerRadius="100%"
              paddingAngle={slices.length > 1 ? 1.5 : 0}
              stroke="var(--color-surface)"
              strokeWidth={2}
              isAnimationActive={false}
            >
              {slices.map((slice) => (
                <Cell key={slice.key} fill={slice.color} />
              ))}
            </Pie>
            <Tooltip
              content={({ active, payload }) => {
                const slice = active ? (payload?.[0]?.payload as BreakdownItem | undefined) : undefined;
                if (!slice) return null;
                return (
                  <div className={styles.tooltip}>
                    <div className={styles.tooltipTitle}>{slice.name}</div>
                    <div className={styles.tooltipRow}>
                      <span>{format(slice.value)}</span>
                      <span className={styles.tooltipValue}>{formatPercent(share(slice, total))}</span>
                    </div>
                  </div>
                );
              }}
            />
          </PieChart>
        </ResponsiveContainer>
        <div className={styles.donutCenter}>
          <span className={styles.donutCenterLabel}>{centerLabel}</span>
          <span className={styles.donutCenterValue}>{format(total)}</span>
        </div>
      </div>
      <ul className={styles.list}>
        {slices.map((slice) => (
          <li key={slice.key} className={styles.listRow}>
            <span aria-hidden className={styles.swatch} style={{ ['--swatch' as string]: slice.color, background: slice.color }} />
            <span className={styles.listName} title={slice.name}>
              {slice.href ? <Link to={slice.href}>{slice.name}</Link> : slice.name}
            </span>
            <span className={styles.listValue}>{format(slice.value)}</span>
            <span className={styles.listShare}>{formatPercent(share(slice, total))}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

interface IRankedBars {
  items: BreakdownItem[];
  /** Receives the item too, for a figure whose unit varies per row. */
  format: (value: number, item?: BreakdownItem) => string;
  /** One colour for every bar unless the items carry their own (aging). */
  color?: string;
  ariaLabel: string;
}

/**
 * Ranked horizontal bars, in HTML rather than SVG: the names here are client
 * and product names, which are long and need to truncate and link like text.
 * Better than a donut for comparing values that are close together.
 */
export function RankedBars({ items, format, color = 'var(--chart-1)', ariaLabel }: IRankedBars) {
  const max = Math.max(...items.map((item) => Math.abs(item.value)), 0);
  return (
    <ul className={styles.bars} aria-label={ariaLabel}>
      {items.map((item) => (
        <li key={item.key} className={styles.barRow}>
          <span className={styles.barName} title={item.name}>
            {item.href ? <Link to={item.href}>{item.name}</Link> : item.name}
          </span>
          <span className={styles.barValue}>{format(item.value, item)}</span>
          <span className={styles.barTrack} aria-hidden>
            <span
              className={styles.barFill}
              style={{
                display: 'block',
                width: max > 0 ? `${(Math.abs(item.value) / max) * 100}%` : '0%',
                ['--bar' as string]: item.color ?? color,
              }}
            />
          </span>
          {item.extra && <span className={styles.barExtra}>{item.extra}</span>}
        </li>
      ))}
    </ul>
  );
}

interface IBreakdownTable {
  items: BreakdownItem[];
  total: number;
  nameLabel: string;
  valueLabel: string;
  format: (value: number) => string;
  /** Extra columns, e.g. a client's current debt. */
  extraColumns?: { label: string; render: (item: BreakdownItem) => ReactNode; numeric?: boolean }[];
}

export function BreakdownTable({ items, total, nameLabel, valueLabel, format, extraColumns = [] }: IBreakdownTable) {
  return (
    <Table>
      <thead>
        <tr>
          <Th>{nameLabel}</Th>
          <Th numeric>{valueLabel}</Th>
          <Th numeric>Доля</Th>
          {extraColumns.map((column) => (
            <Th key={column.label} numeric={column.numeric}>
              {column.label}
            </Th>
          ))}
        </tr>
      </thead>
      <tbody>
        {items.map((item) => (
          <Row key={item.key}>
            <Td name>{item.href ? <Link to={item.href}>{item.name}</Link> : item.name}</Td>
            <Td numeric>{format(item.value)}</Td>
            <Td numeric>{formatPercent(share(item, total))}</Td>
            {extraColumns.map((column) => (
              <Td key={column.label} numeric={column.numeric}>
                {column.render(item)}
              </Td>
            ))}
          </Row>
        ))}
      </tbody>
    </Table>
  );
}
