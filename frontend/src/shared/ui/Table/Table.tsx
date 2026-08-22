import type { CSSProperties, ReactNode } from 'react';
import { Children, createContext, isValidElement, useContext, useMemo } from 'react';

import styles from './Table.module.css';

/**
 * The column headings, so a cell can name itself.
 *
 * Below the layout's breakpoint each row is redrawn as a card and the header
 * row goes away, which would leave a column of bare figures with nothing to say
 * what they are. Rather than making every page repeat its headings on each
 * cell, the table reads them off its own `<thead>` once and hands them down.
 */
const LabelsContext = createContext<readonly string[]>([]);

/** Which column the cell currently rendering sits in. Provided by `Row`. */
const CellIndexContext = createContext(-1);

/** Flattens a heading down to the text a card can print in front of a value. */
function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return '';
}

function childrenOf(node: ReactNode): ReactNode {
  return isValidElement<{ children?: ReactNode }>(node) ? node.props.children : null;
}

/**
 * The heading of each column, by position.
 *
 * Positional rather than keyed, and that is safe for the reason it looks
 * fragile: header and body are written as the same list of columns, including
 * the conditional ones — `{canManage && <ActionsHeader />}` up top and
 * `{canManage && <ActionsCell>}` below. `Children.toArray` drops the `false`
 * from both, so the two lists shorten together and the indices stay paired.
 *
 * A heading it cannot read — `ActionsHeader`, whose label is deliberately
 * invisible — yields an empty string, and a cell with no label simply prints
 * its value, which is what that column wants anyway.
 */
function readHeadings(children: ReactNode): string[] {
  const head = Children.toArray(children).find(
    (child) => isValidElement(child) && child.type === 'thead',
  );
  const headerRow = Children.toArray(childrenOf(head))[0];
  return Children.toArray(childrenOf(headerRow)).map((cell) => textOf(childrenOf(cell)));
}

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
  const labels = useMemo(() => readHeadings(children), [children]);

  return (
    <LabelsContext.Provider value={labels}>
      <div className={[styles.shell, className ?? ''].filter(Boolean).join(' ')} style={style}>
        <table className={styles.table}>{children}</table>
      </div>
    </LabelsContext.Provider>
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

  // Each cell is told its own position on the way past. A context provider
  // renders no element of its own, so the `<tr>` still has only `<td>`s in it.
  const cells = Children.toArray(children).map((cell, index) => (
    <CellIndexContext.Provider key={index} value={index}>
      {cell}
    </CellIndexContext.Provider>
  ));

  if (!onClick) return <tr className={classes || undefined}>{cells}</tr>;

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
      {cells}
    </tr>
  );
}

interface ICell {
  children?: ReactNode;
  /** Tabularises the digits. For money and quantities. */
  numeric?: boolean;
  /** Emphasises the row's identifying column. */
  name?: boolean;
  /** Colours the figure: owed, paid, or held on account for the client. */
  tone?: 'loan' | 'paid' | 'credit';
  colSpan?: number;
  /** For column sizing, which belongs to the page's own stylesheet. */
  className?: string;
  style?: CSSProperties;
}

export function Td({ children, numeric, name, tone, colSpan, className, style }: ICell) {
  const labels = useContext(LabelsContext);
  const index = useContext(CellIndexContext);
  const classes = [
    numeric ? styles.numeric : '',
    name ? styles.name : '',
    tone ? styles[tone] : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  // Carried on the cell rather than printed into it: on a wide screen the
  // column header already says this, and CSS reveals the copy only once the
  // header is gone.
  const label = index < 0 ? '' : (labels[index] ?? '');

  return (
    <td
      className={classes || undefined}
      colSpan={colSpan}
      style={style}
      data-label={label || undefined}
    >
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
