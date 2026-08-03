import { observer } from 'mobx-react-lite';
import { useState } from 'react';

import Button from '../../shared/ui/Button/Button.tsx';
import Field from '../../shared/ui/Field/Field.tsx';
import Input from '../../shared/ui/Input/Input.tsx';
import { useStore } from '../../stores/useStore.ts';
import styles from './Login.module.css';

/**
 * The gate in front of the whole app.
 *
 * Submitting is wired to a plain form so Enter works from either field without
 * a keydown handler on each — which is what people actually do with a login.
 */
function Login() {
  const { auth } = useStore();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  return (
    <div className={styles.screen}>
      <form
        className={styles.card}
        onSubmit={(event) => {
          event.preventDefault();
          void auth.login(email, password);
        }}
      >
        <div className={styles.brand}>
          <div aria-hidden className={styles.mark} />
          Milliy Guruch MChJ
        </div>

        <div>
          <div className={styles.title}>Вход</div>
          <div className={styles.subtitle}>Войдите, чтобы продолжить</div>
        </div>

        {auth.error && (
          // Announced rather than merely shown: the message appears after a
          // submit, when focus is still on the button.
          <div className={styles.error} role="alert">
            {auth.error}
          </div>
        )}

        <Field label="Логин">
          {(id) => (
            <Input
              id={id}
              // The API authenticates by email address. The label keeps the
              // design's wording; the type and placeholder are what tell
              // someone which of their two identifiers to type.
              type="email"
              inputMode="email"
              placeholder="you@example.com"
              autoFocus
              autoComplete="username"
              value={email}
              onChange={(event) => {
                setEmail(event.target.value);
                auth.clearError();
              }}
            />
          )}
        </Field>

        <Field label="Пароль">
          {(id) => (
            <Input
              id={id}
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
                auth.clearError();
              }}
            />
          )}
        </Field>

        <Button
          type="primary"
          block
          submit
          className={styles.submit}
          disabled={auth.submitting}
          text={auth.submitting ? 'Вход…' : 'Войти'}
        />
      </form>
    </div>
  );
}

export default observer(Login);
