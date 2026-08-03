import type { ReactNode } from 'react';

import styles from './Tag.module.css';

export type TagTone = 'neutral' | 'accent' | 'warn' | 'danger' | 'success';

interface ITag {
  children: ReactNode;
  tone?: TagTone;
  /** Sized to sit beside a page title rather than inside a table cell. */
  large?: boolean;
  className?: string;
}

/** Pill label: item types, and the "МАЛО" low-stock flag. */
export default function Tag({ children, tone = 'neutral', large, className }: ITag) {
  return (
    <span
      className={[styles.tag, styles[tone], large ? styles.large : '', className ?? '']
        .filter(Boolean)
        .join(' ')}
    >
      {children}
    </span>
  );
}
