import styles from './FormError.module.css';

/**
 * A failed write, reported where the user is standing.
 *
 * `role="alert"` so a screen reader announces it without the focus having to
 * move: the button that failed keeps focus, and the reason arrives on its own.
 */
export default function FormError({ children }: { children: string }) {
  return (
    <p className={styles.error} role="alert">
      {children}
    </p>
  );
}
