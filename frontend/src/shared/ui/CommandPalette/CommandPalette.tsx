import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { IconType } from 'react-icons';
import { LuCornerDownLeft, LuSearch } from 'react-icons/lu';

import Icon from '../Icon/Icon.tsx';
import styles from './CommandPalette.module.css';

export interface PaletteEntry {
  id: string;
  /** Heading the entry is listed under: «Разделы», «Товары», «Клиенты»… */
  group: string;
  label: string;
  /** Secondary line: a phone number, a stock level. */
  hint?: string;
  glyph: IconType;
  run: () => void;
}

interface ICommandPalette {
  entries: readonly PaletteEntry[];
  onClose: () => void;
}

/** How many matches each group shows, so one long list cannot bury the rest. */
const PER_GROUP = 6;

function normalise(text: string): string {
  return text.toLocaleLowerCase('ru').replace(/ё/g, 'е').trim();
}

/**
 * Jump anywhere by typing: a section, a product, a client, a supplier, or an
 * action such as «Новая продажа».
 *
 * Opened by Ctrl/⌘ K and by the labelled «Поиск» button in the top bar — the
 * shortcut is for people who learn shortcuts, the button is for everybody else.
 * Arrow keys move, Enter opens, Escape closes; the mouse works as well.
 */
export default function CommandPalette({ entries, onClose }: ICommandPalette) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const results = useMemo(() => {
    const needle = normalise(query);
    const groups = new Map<string, PaletteEntry[]>();
    for (const entry of entries) {
      if (needle) {
        const haystack = normalise(`${entry.label} ${entry.hint ?? ''}`);
        if (!haystack.includes(needle)) continue;
      }
      const list = groups.get(entry.group) ?? [];
      if (list.length < PER_GROUP) list.push(entry);
      groups.set(entry.group, list);
    }
    return [...groups.entries()];
  }, [entries, query]);

  const flat = useMemo(() => results.flatMap(([, list]) => list), [results]);
  const clampedActive = Math.min(active, Math.max(flat.length - 1, 0));

  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-index="${clampedActive}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [clampedActive]);

  const choose = (entry: PaletteEntry | undefined) => {
    if (!entry) return;
    onClose();
    entry.run();
  };

  let index = -1;

  return (
    <div className={styles.backdrop} onMouseDown={onClose}>
      <div
        className={styles.panel}
        role="dialog"
        aria-modal="true"
        aria-label="Поиск по системе"
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            onClose();
          } else if (event.key === 'ArrowDown') {
            event.preventDefault();
            setActive((clampedActive + 1) % Math.max(flat.length, 1));
          } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            setActive((clampedActive - 1 + flat.length) % Math.max(flat.length, 1));
          } else if (event.key === 'Enter') {
            event.preventDefault();
            choose(flat[clampedActive]);
          }
        }}
      >
        <div className={styles.inputRow}>
          <span className={styles.inputIcon}>
            <Icon glyph={LuSearch} size={22} strokeWidth={1.75} />
          </span>
          <input
            ref={inputRef}
            className={styles.input}
            placeholder="Найти товар, клиента, раздел или действие…"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={flat.length ? `${listId}-${clampedActive}` : undefined}
          />
          <kbd className={styles.kbd}>Esc</kbd>
        </div>

        <div className={styles.results} ref={listRef} id={listId} role="listbox">
          {flat.length === 0 ? (
            <div className={styles.empty}>
              Ничего не найдено по запросу «{query.trim()}»
            </div>
          ) : (
            results.map(([group, list]) => (
              <div key={group} role="group" aria-label={group}>
                <div className={styles.groupLabel}>{group}</div>
                {list.map((entry) => {
                  index += 1;
                  const mine = index;
                  const isActive = mine === clampedActive;
                  return (
                    <div
                      key={entry.id}
                      id={`${listId}-${mine}`}
                      data-index={mine}
                      role="option"
                      aria-selected={isActive}
                      className={[styles.option, isActive ? styles.optionActive : '']
                        .filter(Boolean)
                        .join(' ')}
                      onMouseMove={() => setActive(mine)}
                      onClick={() => choose(entry)}
                    >
                      <span className={styles.optionIcon}>
                        <Icon glyph={entry.glyph} size={20} strokeWidth={1.75} />
                      </span>
                      <span className={styles.optionText}>
                        <span className={styles.optionLabel}>{entry.label}</span>
                        {entry.hint && <span className={styles.optionHint}>{entry.hint}</span>}
                      </span>
                      {isActive && (
                        <span className={styles.enter} aria-hidden>
                          <Icon glyph={LuCornerDownLeft} size={16} strokeWidth={2} />
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <div className={styles.footer}>
          <span>
            <kbd className={styles.kbd}>↑</kbd> <kbd className={styles.kbd}>↓</kbd> выбор
          </span>
          <span>
            <kbd className={styles.kbd}>Enter</kbd> открыть
          </span>
          <span>
            <kbd className={styles.kbd}>Esc</kbd> закрыть
          </span>
        </div>
      </div>
    </div>
  );
}
