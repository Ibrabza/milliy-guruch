import { observer } from 'mobx-react-lite';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';

import { auditService } from '../../shared/api/index.ts';
import type { AuditEntry, AuditEntryDetail } from '../../shared/api/index.ts';
import { ACTION_LABELS, ACTION_TONES, ENTITY_LABELS, fieldLabel } from '../../shared/lib/audit.ts';
import { describeError } from '../../shared/lib/errors.ts';
import { formatDate, formatDateTime, formatMoney } from '../../shared/lib/format.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import Dialog from '../../shared/ui/Dialog/Dialog.tsx';
import FormError from '../../shared/ui/FormError/FormError.tsx';
import Tag from '../../shared/ui/Tag/Tag.tsx';
import { useStore } from '../../stores/useStore.ts';
import styles from './AuditEntryDialog.module.css';
import {
  isDateString,
  isMoneyKey,
  isRecord,
  isTimestampString,
  liveRecordLink,
  OUTCOME_LABELS,
  resolveId,
  type Snapshot,
  unionKeys,
} from './auditValues.ts';

interface IAuditEntryDialog {
  /** The list row: shown at once, while the full entry loads. */
  entry: AuditEntry;
  onClose: () => void;
  /** Narrows the log to this one record. */
  onShowHistory?: (entry: AuditEntry) => void;
}

/**
 * One change, in full.
 *
 * The list row already says who, when and a one-line summary; this adds what
 * the record looked like. Snapshots are rendered field by field with the
 * app's own formatting (money as money, ids as names) and never as raw JSON,
 * because the reader is the owner checking their books, not a developer.
 */
function AuditEntryDialog({ entry, onClose, onShowHistory }: IAuditEntryDialog) {
  const { data } = useStore();
  const [detail, setDetail] = useState<AuditEntryDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    let live = true;
    auditService.get(entry.id).then(
      (loaded) => live && setDetail(loaded),
      (cause: unknown) => live && setError(describeError(cause, 'Не удалось загрузить запись')),
    );
    return () => {
      live = false;
    };
  }, [entry.id]);

  const link = liveRecordLink(entry.entity, entry.entityId, data);
  const outcome = typeof entry.meta?.outcome === 'string' ? OUTCOME_LABELS[entry.meta.outcome] : undefined;

  return (
    <Dialog
      title={entry.summary}
      onClose={onClose}
      wide={entry.action !== 'import'}
      actions={
        <>
          {onShowHistory && entry.entityId && (
            <Button type="secondary" text="Вся история записи" onClick={() => onShowHistory(entry)} />
          )}
          <Button type="primary" text="Закрыть" onClick={onClose} />
        </>
      }
    >
      <dl className={styles.facts}>
        <dt>Когда</dt>
        <dd>{formatDateTime(entry.occurredAt)}</dd>
        <dt>Кто</dt>
        <dd>
          {entry.user.fullName || entry.user.email}
          {entry.user.fullName && <span className={styles.muted}> · {entry.user.email}</span>}
        </dd>
        <dt>Действие</dt>
        <dd className={styles.tags}>
          <Tag tone={ACTION_TONES[entry.action]}>{ACTION_LABELS[entry.action]}</Tag>
          <Tag>{ENTITY_LABELS[entry.entity] ?? entry.entity}</Tag>
          {entry.entityId && entry.action !== 'import' && (
            <span className={styles.muted}>#{entry.entityId}</span>
          )}
        </dd>
        {outcome && (
          <>
            <dt>Итог</dt>
            <dd>{outcome}</dd>
          </>
        )}
        {link && (
          <>
            <dt>Запись</dt>
            <dd>
              <Link to={link} onClick={onClose} className={styles.link}>
                Открыть
              </Link>
            </dd>
          </>
        )}
      </dl>

      {error && <FormError>{error}</FormError>}
      {!detail && !error && (
        <p className={styles.muted} role="status">
          Загрузка…
        </p>
      )}

      {detail && detail.action === 'update' && (
        <Diff detail={detail} showAll={showAll} onToggle={() => setShowAll((all) => !all)} />
      )}
      {detail && detail.action === 'create' && detail.after && (
        <Section title="Созданная запись">
          <Fields snapshot={detail.after} />
        </Section>
      )}
      {detail && detail.action === 'delete' && detail.before && (
        <Section title="Удалённая запись">
          <Fields snapshot={detail.before} />
        </Section>
      )}
      {detail && detail.action === 'import' && detail.meta && (
        <Section title="Итоги импорта">
          <Fields snapshot={detail.meta} />
        </Section>
      )}
    </Dialog>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className={styles.section}>
      <h3 className={styles.sectionTitle}>{title}</h3>
      {children}
    </section>
  );
}

function Diff({
  detail,
  showAll,
  onToggle,
}: {
  detail: AuditEntryDetail;
  showAll: boolean;
  onToggle: () => void;
}) {
  const changed = new Set(detail.changedFields);
  const keys = showAll ? unionKeys(detail.before, detail.after) : detail.changedFields;

  return (
    <Section title={showAll ? 'Все поля' : 'Что изменилось'}>
      {keys.length === 0 ? (
        <p className={styles.muted}>Поля не изменились.</p>
      ) : (
        <div className={styles.scroll}>
          <table className={styles.diff}>
            <thead>
              <tr>
                <th>Поле</th>
                <th>Было</th>
                <th>Стало</th>
              </tr>
            </thead>
            <tbody>
              {keys.map((key) => {
                const isChanged = changed.has(key);
                return (
                  <tr key={key} className={isChanged ? undefined : styles.same}>
                    <th scope="row">{fieldLabel(key)}</th>
                    <td className={isChanged ? styles.old : undefined}>
                      <Value field={key} value={detail.before?.[key]} />
                    </td>
                    <td className={isChanged ? styles.new : undefined}>
                      <Value field={key} value={detail.after?.[key]} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <button type="button" className={styles.toggle} onClick={onToggle}>
        {showAll ? 'Только изменённые поля' : 'Показать все поля'}
      </button>
    </Section>
  );
}

function Fields({ snapshot }: { snapshot: Snapshot }) {
  return (
    <dl className={styles.fields}>
      {Object.entries(snapshot).map(([key, value]) => (
        <div key={key} className={styles.fieldRow}>
          <dt>{fieldLabel(key)}</dt>
          <dd>
            <Value field={key} value={value} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Nested rows, e.g. a sale's lines, as a small table rather than JSON. */
const isNameKey = (key: string) => /^(item|client|supplier|type)(Id|_id)$|^name$/.test(key);

function SubTable({ rows }: { rows: Snapshot[] }) {
  // What the line is comes before what it cost: the item, then the figures.
  const keys = unionKeys(...rows).sort((a, b) => Number(isNameKey(b)) - Number(isNameKey(a)));
  return (
    <table className={styles.sub}>
      <thead>
        <tr>
          {keys.map((key) => (
            <th key={key}>{fieldLabel(key)}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, index) => (
          <tr key={index}>
            {keys.map((key) => (
              <td key={key}>
                <Value field={key} value={row[key]} />
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const Value = observer(function Value({ field, value }: { field: string; value: unknown }) {
  const { data } = useStore();

  if (value === null || value === undefined || value === '') return <span className={styles.muted}>—</span>;
  if (typeof value === 'boolean') return <>{value ? 'Да' : 'Нет'}</>;

  if (Array.isArray(value)) {
    if (value.length === 0) return <span className={styles.muted}>—</span>;
    if (value.every(isRecord)) return <SubTable rows={value} />;
    return <>{value.map(String).join(', ')}</>;
  }
  if (isRecord(value)) return <Fields snapshot={value} />;

  const name = resolveId(field, value, data);
  if (name !== undefined) return <>{name}</>;

  if (field === 'outcome' && typeof value === 'string') return <>{OUTCOME_LABELS[value] ?? value}</>;
  if (isTimestampString(value)) return <>{formatDateTime(value)}</>;
  if (isDateString(value)) return <>{formatDate(value)}</>;

  const numeric = typeof value === 'number' ? value : typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : null;
  if (numeric !== null && isMoneyKey(field)) return <>{formatMoney(numeric)}</>;
  if (typeof value === 'number') return <>{value.toLocaleString('ru-RU')}</>;

  return <>{String(value)}</>;
});

export default observer(AuditEntryDialog);
