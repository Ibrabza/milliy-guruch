import { observer } from 'mobx-react-lite';
import { useState } from 'react';
import { LuPackage, LuReceipt, LuUsers, LuWheat } from 'react-icons/lu';

import Button from '../../shared/ui/Button/Button.tsx';
import Field from '../../shared/ui/Field/Field.tsx';
import Icon from '../../shared/ui/Icon/Icon.tsx';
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
      {/* Desktop only: what this place is, before the form asks for anything. */}
      <aside className={styles.hero} aria-hidden>
        <div className={styles.heroBrand}>
          <div className={styles.heroMark}>
            <Icon glyph={LuWheat} size={24} strokeWidth={2} />
          </div>
          Milliy Guruch MChJ
        </div>
        <div className={styles.heroBody}>
          <h1 className={styles.heroTitle}>Склад, продажи и расчёты — в одном месте</h1>
          <ul className={styles.heroList}>
            <li>
              <Icon glyph={LuPackage} size={20} strokeWidth={1.75} />
              Остатки товара и поступления
            </li>
            <li>
              <Icon glyph={LuReceipt} size={20} strokeWidth={1.75} />
              Продажи и оплаты
            </li>
            <li>
              <Icon glyph={LuUsers} size={20} strokeWidth={1.75} />
              Долги клиентов и поставщиков
            </li>
          </ul>
        </div>
        <div className={styles.heroFoot}>© {new Date().getFullYear()} Milliy Guruch</div>
      </aside>

      <main className={styles.formSide}>
      <form
        className={styles.card}
        onSubmit={(event) => {
          event.preventDefault();
          void auth.login(email, password);
        }}
      >
        <div className={styles.brand}>
          <div aria-hidden className={styles.mark}>
            <Icon glyph={LuWheat} size={20} strokeWidth={2} />
          </div>
          Milliy Guruch MChJ
        </div>

        <div>
          <h2 className={styles.title}>Вход в систему</h2>
          <div className={styles.subtitle}>Введите электронную почту и пароль</div>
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
      </main>
    </div>
  );
}

export default observer(Login);
