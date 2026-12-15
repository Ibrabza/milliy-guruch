import { LuMoon, LuSun } from 'react-icons/lu';

import {
  setTextScale,
  setTheme,
  TEXT_SCALES,
  usePreferences,
} from '../../lib/preferences.ts';
import Icon from '../Icon/Icon.tsx';
import styles from './Preferences.module.css';

/** The three «A»s grow with the size they pick, so the choice reads at a glance. */
const GLYPH_SIZE: Record<string, number> = { md: 14, lg: 17, xl: 20 };

/**
 * Text size and colour theme, side by side in the top bar.
 *
 * Both are labelled in words for a screen reader and in a tooltip for a mouse:
 * a sun or moon on its own is a guess, and "A A A" means nothing until it is
 * explained once.
 */
export default function Preferences({ compact }: { compact?: boolean }) {
  const { theme, textScale } = usePreferences();
  const dark = theme === 'dark';

  const cycleText = () => {
    const index = TEXT_SCALES.findIndex((s) => s.value === textScale);
    setTextScale(TEXT_SCALES[(index + 1) % TEXT_SCALES.length].value);
  };

  return (
    <div className={styles.group}>
      {compact ? (
        <button
          type="button"
          className={styles.iconButton}
          onClick={cycleText}
          title="Размер текста"
          aria-label={`Размер текста: ${TEXT_SCALES.find((s) => s.value === textScale)?.label}`}
        >
          <span className={styles.aa}>Aa</span>
        </button>
      ) : (
        <div className={styles.segmented} role="radiogroup" aria-label="Размер текста">
          {TEXT_SCALES.map((scale) => (
            <button
              key={scale.value}
              type="button"
              role="radio"
              aria-checked={textScale === scale.value}
              aria-label={scale.label}
              title={`Текст: ${scale.label.toLowerCase()}`}
              className={[styles.segment, textScale === scale.value ? styles.segmentActive : '']
                .filter(Boolean)
                .join(' ')}
              onClick={() => setTextScale(scale.value)}
            >
              <span style={{ fontSize: GLYPH_SIZE[scale.value] }}>A</span>
            </button>
          ))}
        </div>
      )}

      <button
        type="button"
        className={styles.iconButton}
        onClick={() => setTheme(dark ? 'light' : 'dark')}
        aria-label={dark ? 'Светлая тема' : 'Тёмная тема'}
        title={dark ? 'Включить светлую тему' : 'Включить тёмную тему'}
      >
        <Icon glyph={dark ? LuSun : LuMoon} size={20} strokeWidth={1.75} />
      </button>
    </div>
  );
}
