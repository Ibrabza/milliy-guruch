import type { ReactNode } from 'react';
import { useEffect, useId, useRef } from 'react';

import styles from './Dialog.module.css';

/**
 * Open dialogs, innermost last.
 *
 * The add-item dialog can open the add-type dialog on top of itself, and a
 * single Escape should dismiss only the one in front. Each dialog registers
 * here and ignores the key unless it is the last entry.
 */
const stack: symbol[] = [];

interface IDialog {
  title: string;
  /** Explanatory line under the title, as on the threshold dialog. */
  description?: string;
  children: ReactNode;
  /** Footer buttons — cancel and confirm. */
  actions: ReactNode;
  onClose: () => void;
  narrow?: boolean;
  /** For a dialog holding a table of controls — editing a sale's lines. */
  wide?: boolean;
}

export default function Dialog({
  title,
  description,
  children,
  actions,
  onClose,
  narrow,
  wide,
}: IDialog) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  // Kept in a ref so the Escape effect below never has to re-subscribe when the
  // parent hands down a fresh closure, which would reshuffle the stack.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    const token = Symbol('dialog');
    stack.push(token);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && stack.at(-1) === token) {
        event.stopPropagation();
        onCloseRef.current();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    // Focus moves into the dialog so the keyboard follows the eye, and so
    // Escape reaches the handler without the user clicking first.
    dialogRef.current?.focus();

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      stack.splice(stack.indexOf(token), 1);
    };
  }, []);

  return (
    <div
      className={styles.backdrop}
      // Only a click that both starts and ends on the backdrop dismisses:
      // a drag that began inside the dialog must not close it.
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className={[styles.dialog, narrow ? styles.narrow : '', wide ? styles.wide : '']
          .filter(Boolean)
          .join(' ')}
        role="dialog"
        aria-modal
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <div className={styles.title} id={titleId}>
          {title}
        </div>
        {description && <div className={styles.body}>{description}</div>}
        {children}
        <div className={styles.actions}>{actions}</div>
      </div>
    </div>
  );
}
