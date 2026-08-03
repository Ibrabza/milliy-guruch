import type { CSSProperties, ReactNode } from 'react';
import { useId } from 'react';

import styles from './Field.module.css';

interface IField {
  label: string;
  /** Receives the id to hang off the control, wiring the label to it. */
  children: (id: string) => ReactNode;
  className?: string;
  style?: CSSProperties;
}

/**
 * A labelled form control.
 *
 * The child is a function so the generated id reaches whatever control is
 * inside — including the cases where the field holds a control plus a button,
 * as the item-type picker does.
 */
export default function Field({ label, children, className, style }: IField) {
  const id = useId();

  return (
    <div className={[styles.field, className ?? ''].filter(Boolean).join(' ')} style={style}>
      <label className={styles.label} htmlFor={id}>
        {label}
      </label>
      {children(id)}
    </div>
  );
}
