import type { CSSProperties } from 'react';

import Card from '../Card/Card.tsx';
import styles from './StatCard.module.css';

interface IStatCard {
  /** Small uppercase label above the figure. */
  kicker: string;
  value: string;
  /**
   * Colours the figure: what is owed, what has been paid, or what is held on
   * account. `credit` is the accent rather than the success green — a
   * prepayment is not income, it is money that still belongs to the client.
   */
  tone?: 'loan' | 'paid' | 'credit';
  compact?: boolean;
  className?: string;
  style?: CSSProperties;
}

/** A single figure on a white card — the stat grids on every detail page. */
export default function StatCard({ kicker, value, tone, compact, className, style }: IStatCard) {
  const valueClasses = [styles.value, compact ? styles.compact : '', tone ? styles[tone] : '']
    .filter(Boolean)
    .join(' ');

  return (
    <Card className={[styles.card, className ?? ''].filter(Boolean).join(' ')} style={style}>
      <div className={styles.kicker}>{kicker}</div>
      <div className={valueClasses}>{value}</div>
    </Card>
  );
}
