import type { CSSProperties, ReactNode } from 'react';
import { LuArrowDownRight, LuArrowUpRight, LuMinus } from 'react-icons/lu';

import { formatDelta } from '../../lib/format.ts';
import Card from '../Card/Card.tsx';
import Icon from '../Icon/Icon.tsx';
import styles from './StatCard.module.css';

interface IStatCard {
  /** Short label above the figure, in sentence case. */
  kicker: string;
  value: string;
  /**
   * Colours the figure: what is owed, what has been paid, or what is held on
   * account. `credit` is the accent rather than the success green — a
   * prepayment is not income, it is money that still belongs to the client.
   */
  tone?: 'loan' | 'paid' | 'credit';
  compact?: boolean;
  /**
   * % change against the previous period. `null` means there was nothing to
   * compare with and reads «—»; leave it out for a figure that has no previous
   * value at all, such as a current balance.
   */
  delta?: number | null;
  /** Whether a rise is good news. A rise in expenses is red. Default true. */
  goodWhenUp?: boolean;
  /** A muted line under the figure: a margin, an estimate caveat. */
  note?: ReactNode;
  className?: string;
  style?: CSSProperties;
}

/** A single figure on a white card — the stat grids on every detail page. */
export default function StatCard({
  kicker,
  value,
  tone,
  compact,
  delta,
  goodWhenUp = true,
  note,
  className,
  style,
}: IStatCard) {
  const valueClasses = [styles.value, compact ? styles.compact : '', tone ? styles[tone] : '']
    .filter(Boolean)
    .join(' ');

  return (
    <Card className={[styles.card, className ?? ''].filter(Boolean).join(' ')} style={style}>
      <div className={styles.kicker}>{kicker}</div>
      <div className={valueClasses}>{value}</div>
      {delta !== undefined && <Delta value={delta} goodWhenUp={goodWhenUp} />}
      {note && <div className={styles.note}>{note}</div>}
    </Card>
  );
}

/**
 * The change badge. Colour says better or worse, and the arrow and the sign say
 * up or down, so neither depends on telling red from green.
 */
function Delta({ value, goodWhenUp }: { value: number | null; goodWhenUp: boolean }) {
  if (value === null || value === 0) {
    return (
      <div className={[styles.delta, styles.flat].join(' ')} title="Нет данных для сравнения">
        <Icon glyph={LuMinus} size={14} strokeWidth={2} />
        {value === null ? '—' : formatDelta(0)}
        <span className={styles.deltaHint}>к прошлому периоду</span>
      </div>
    );
  }
  const better = value > 0 === goodWhenUp;
  return (
    <div className={[styles.delta, better ? styles.better : styles.worse].join(' ')}>
      <Icon glyph={value > 0 ? LuArrowUpRight : LuArrowDownRight} size={14} strokeWidth={2} />
      {formatDelta(value)}
      <span className={styles.deltaHint}>к прошлому периоду</span>
    </div>
  );
}
