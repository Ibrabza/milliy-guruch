import type { CSSProperties, ReactNode } from 'react';

import styles from './Card.module.css';

interface ICard {
  children?: ReactNode;
  /** Larger radius and a column layout, for the standalone form cards. */
  form?: boolean;
  className?: string;
  style?: CSSProperties;
}

/** The white panel every card, form and stat tile is built on. */
export default function Card({ children, form, className, style }: ICard) {
  return (
    <div
      className={[styles.card, form ? styles.form : '', className ?? ''].filter(Boolean).join(' ')}
      style={style}
    >
      {children}
    </div>
  );
}
