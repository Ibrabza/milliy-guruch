import type { ReactNode } from 'react';
import { useState } from 'react';

import Button from '../Button/Button.tsx';
import Card from '../Card/Card.tsx';
import styles from './charts.module.css';

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
  disabled?: boolean;
  title?: string;
}

interface ISegmented<T extends string> {
  options: readonly SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  label: string;
}

/** A row of mutually exclusive buttons: chart type, sort, grouping. */
export function Segmented<T extends string>({ options, value, onChange, label }: ISegmented<T>) {
  return (
    <div className={styles.segmented} role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className={styles.segment}
          aria-pressed={option.value === value}
          disabled={option.disabled}
          title={option.title}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

interface IChartCard {
  title: ReactNode;
  subtitle?: ReactNode;
  /** Chart-type toggles and the like, beside the title. */
  tools?: ReactNode;
  /** A second row under the head: metric chips, sort tabs. */
  controls?: ReactNode;
  /** Short notes under the plot: estimates, ignored filters. */
  footer?: ReactNode;
  loading: boolean;
  error: string | null;
  onRetry?: () => void;
  /** Whether there is anything at all to draw yet. */
  hasData: boolean;
  /** True when there is data but every value in it is zero. */
  empty?: boolean;
  emptyText?: string;
  /** The plot. */
  children: ReactNode;
  /**
   * The same data as a table. Not optional: it is the fallback for the palette
   * slots too pale to read on white, and the only form a screen reader can use.
   */
  table: () => ReactNode;
  className?: string;
}

/**
 * The frame every chart on the statistics page sits in.
 *
 * Loading, error and empty states are decided here, once, so every widget
 * behaves the same: the first load shows a placeholder, a refetch dims the
 * chart already on screen rather than replacing it with a spinner, and a
 * failure is confined to its own card with its own retry.
 */
export default function ChartCard({
  title,
  subtitle,
  tools,
  controls,
  footer,
  loading,
  error,
  onRetry,
  hasData,
  empty,
  emptyText = 'Нет данных за этот период',
  children,
  table,
  className,
}: IChartCard) {
  const [asTable, setAsTable] = useState(false);

  let body: ReactNode;
  if (error && !loading) {
    body = (
      <div className={styles.error} role="alert">
        {error}
        {onRetry && <Button type="secondary" text="Повторить" onClick={onRetry} />}
      </div>
    );
  } else if (!hasData) {
    body = (
      <div className={styles.placeholder} role="status">
        <span aria-hidden className={styles.spinner} />
      </div>
    );
  } else if (empty) {
    body = <div className={styles.placeholder}>{emptyText}</div>;
  } else {
    body = asTable ? table() : children;
  }

  return (
    <Card className={[styles.card, className ?? ''].filter(Boolean).join(' ')}>
      <div className={styles.head}>
        <div className={styles.titles}>
          <h3 className={styles.title}>
            {title}
            {loading && hasData && <span aria-label="Обновление" className={styles.spinner} />}
          </h3>
          {subtitle && <div className={styles.subtitle}>{subtitle}</div>}
        </div>
        <div className={styles.tools}>
          {!asTable && tools}
          <Segmented
            label="Вид"
            value={asTable ? 'table' : 'chart'}
            onChange={(v) => setAsTable(v === 'table')}
            options={[
              { value: 'chart', label: 'График' },
              { value: 'table', label: 'Таблица' },
            ]}
          />
        </div>
      </div>
      {controls && <div className={styles.controls}>{controls}</div>}
      <div className={[styles.body, loading && hasData ? styles.stale : ''].filter(Boolean).join(' ')}>
        {body}
      </div>
      {footer && <div className={styles.note}>{footer}</div>}
    </Card>
  );
}

export interface LegendEntry {
  key: string;
  label: string;
  color: string;
  value?: string;
}

/** A plain legend: swatch, label, and optionally the figure. */
export function Legend({ entries }: { entries: LegendEntry[] }) {
  return (
    <div className={styles.legend}>
      {entries.map((entry) => (
        <span key={entry.key} className={styles.legendItem}>
          <span aria-hidden className={styles.swatch} style={{ ['--swatch' as string]: entry.color }} />
          {entry.label}
          {entry.value && <span className={styles.legendValue}>{entry.value}</span>}
        </span>
      ))}
    </div>
  );
}

interface IMetricChips {
  options: LegendEntry[];
  selected: readonly string[];
  onToggle: (key: string) => void;
  max: number;
}

/**
 * The metric picker, which is also the chart's legend: one chip per metric,
 * its colour swatch beside its name. Clicking one adds or removes that line.
 *
 * The last chip on cannot be switched off, and past the cap no new one can be
 * switched on; both are disabled rather than ignored, with the reason given.
 */
export function MetricChips({ options, selected, onToggle, max }: IMetricChips) {
  const full = selected.length >= max;
  return (
    <>
      <div className={styles.chips} role="group" aria-label="Показатели">
        {options.map((option) => {
          const on = selected.includes(option.key);
          const locked = (on && selected.length === 1) || (!on && full);
          return (
            <button
              key={option.key}
              type="button"
              className={styles.chip}
              aria-pressed={on}
              disabled={locked}
              title={
                on && selected.length === 1
                  ? 'Нужен хотя бы один показатель'
                  : !on && full
                    ? `Не более ${max} показателей`
                    : undefined
              }
              onClick={() => onToggle(option.key)}
            >
              <span aria-hidden className={styles.swatch} style={{ ['--swatch' as string]: option.color }} />
              {option.label}
            </button>
          );
        })}
      </div>
      {full && <span className={styles.hint}>Не более {max} показателей</span>}
    </>
  );
}
