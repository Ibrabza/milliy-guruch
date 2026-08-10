import type { CSSProperties, ReactNode } from 'react';

import styles from './Table.module.css';

interface ITable {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
}

/**
 * A data table on a white card. The card is part of the component rather than
 * the page's job, because every table in the design wears one and clipping it
 * is what rounds the header and last row.
 */
export default function Table({ children, className, style }: ITable) {
  return (
    <div className={[styles.shell, className ?? ''].filter(Boolean).join(' ')} style={style}>
      <table className={styles.table}>{children}</table>
    </div>
  );
}

interface IRow {
  children: ReactNode;
  /** Makes the whole row activate — by click, Enter or Space. */
  onClick?: () => void;
  /** Tightens the vertical padding, for rows made of form controls. */
  compact?: boolean;
  /** For a row the page wants to mark out — a client over their debt limit. */
  className?: string;
}

/**
 * A table row that may navigate.
 *
 * The row keeps its native `row` role rather than being relabelled a button:
 * overriding it would break the grid the surrounding table describes to
 * assistive tech. It gains a tab stop and Enter/Space handling instead, so the
 * design's click-anywhere-on-the-row target is reachable without a mouse.
 */
export function Row({ children, onClick, compact, className }: IRow) {
  const classes = [
    compact ? styles.compact : '',
    onClick ? styles.clickable : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  if (!onClick) return <tr className={classes || undefined}>{children}</tr>;

  return (
    <tr
      className={classes}
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onClick();
        }
      }}
    >
      {children}
    </tr>
  );
}

interface ICell {
  children?: ReactNode;
  /** Tabularises the digits. For money and quantities. */
  numeric?: boolean;
  /** Emphasises the row's identifying column. */
  name?: boolean;
  /** Colours the figure: what is owed, or what has been paid. */
  tone?: 'loan' | 'paid';
  colSpan?: number;
  /** For column sizing, which belongs to the page's own stylesheet. */
  className?: string;
  style?: CSSProperties;
}

export function Td({ children, numeric, name, tone, colSpan, className, style }: ICell) {
  const classes = [
    numeric ? styles.numeric : '',
    name ? styles.name : '',
    tone ? styles[tone] : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <td className={classes || undefined} colSpan={colSpan} style={style}>
      {children}
    </td>
  );
}

export function Th({
  children,
  numeric,
  className,
  style,
}: Pick<ICell, 'children' | 'numeric' | 'className' | 'style'>) {
  return (
    <th
      className={
        [numeric ? styles.numeric : '', className ?? ''].filter(Boolean).join(' ') || undefined
      }
      style={style}
    >
      {children}
    </th>
  );
}

/** Placeholder row for a table with nothing in it yet. */
export function EmptyRow({ colSpan, children }: { colSpan: number; children: ReactNode }) {
  return (
    <tr>
      <td className={styles.empty} colSpan={colSpan}>
        {children}
      </td>
    </tr>
  );
}
