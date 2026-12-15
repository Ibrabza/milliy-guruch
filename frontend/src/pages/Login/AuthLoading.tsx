import styles from './Login.module.css';

/**
 * Shown while the opening `GET /api/auth/me` is in flight.
 *
 * Without it the login card would render for the length of one round trip and
 * then vanish, which reads as being logged out and immediately logged back in.
 */
export default function AuthLoading() {
  return (
    <div className={styles.loadingScreen}>
      <span className={styles.loading}>Загрузка…</span>
    </div>
  );
}
