import { observer } from 'mobx-react-lite';
import { useMemo, useState } from 'react';
import { LuFileSpreadsheet, LuTriangleAlert, LuUpload } from 'react-icons/lu';

import type { ImportRowBase } from '../../shared/api/types.ts';
import { describeError } from '../../shared/lib/errors.ts';
import { formatMoney } from '../../shared/lib/format.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import Dialog from '../../shared/ui/Dialog/Dialog.tsx';
import Field from '../../shared/ui/Field/Field.tsx';
import FormError from '../../shared/ui/FormError/FormError.tsx';
import Icon from '../../shared/ui/Icon/Icon.tsx';
import Select from '../../shared/ui/Select/Select.tsx';
import Tag from '../../shared/ui/Tag/Tag.tsx';
import styles from './ImportDialog.module.css';
import { describeRow, useImportKinds } from './imports.ts';
import type { ImportKindKey, ImportRun } from './imports.ts';

/** 10 MB, as the server enforces. Checked here so it fails before the upload. */
const MAX_BYTES = 10 * 1024 * 1024;

/**
 * Where the flow has got to.
 *
 * The two-step shape is the point of the component, not decoration around it:
 * an import that runs twice doubles every figure it carries, and nothing on
 * either side can tell a re-upload from a second file covering a later period.
 * So nothing is written until somebody has read what the dry run says it will
 * do and pressed a second button that names it.
 */
type Stage = 'choosing' | 'previewed' | 'done';

interface IImportDialog {
  /** Which uploads this screen offers. A picker appears when there are several. */
  kinds: readonly ImportKindKey[];
  onClose: () => void;
}

function ImportDialog({ kinds, onClose }: IImportDialog) {
  const available = useImportKinds(kinds);
  const [selected, setSelected] = useState(available[0]?.key);
  const [file, setFile] = useState<File | null>(null);
  const [run, setRun] = useState<ImportRun | null>(null);
  const [stage, setStage] = useState<Stage>('choosing');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const kind = available.find((candidate) => candidate.key === selected) ?? available[0];
  const summary = run?.summary ?? null;

  /** Rows the person needs to look at. A clean run lists nothing. */
  const problems = useMemo(() => {
    if (!run) return [];
    return (run.report.rows as ImportRowBase[]).filter((row) => row.error || row.warning);
  }, [run]);

  // Changing either the file or the file's kind invalidates a preview that was
  // taken of something else — and would otherwise leave a confirm button that
  // imports one thing while the panel above describes another.
  const reset = () => {
    setRun(null);
    setStage('choosing');
    setError(null);
  };

  const pickFile = (chosen: File | null) => {
    reset();
    if (chosen && chosen.size > MAX_BYTES) {
      setFile(null);
      setError('Файл больше 10 МБ — сервер такой не примет.');
      return;
    }
    setFile(chosen);
  };

  const upload = async (dryRun: boolean) => {
    if (!file || !kind || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await kind.run(file, dryRun);
      setRun(result);
      setStage(dryRun ? 'previewed' : 'done');
      // Only a real run changed anything, and only then is a re-read honest:
      // refreshing after a dry run would redraw identical figures and suggest
      // something had happened.
      if (!dryRun) await kind.refresh();
    } catch (cause) {
      setError(describeError(cause, 'Не удалось прочитать файл'));
      setStage('choosing');
      setRun(null);
    } finally {
      setBusy(false);
    }
  };

  if (!kind) return null;

  return (
    <Dialog
      wide
      title="Импорт из Excel"
      onClose={onClose}
      actions={
        stage === 'done' ? (
          <Button type="primary" text="Готово" onClick={onClose} />
        ) : (
          <>
            <Button type="secondary" text="Отмена" disabled={busy} onClick={onClose} />
            {stage === 'previewed' ? (
              // Says what it is about to do, because this is the click that
              // cannot be taken back by pressing it again — pressing it again
              // imports the file a second time.
              <Button
                type="primary"
                disabled={busy}
                onClick={() => void upload(false)}
                text={busy ? 'Импорт…' : `Импортировать · ${kind.label.toLowerCase()}`}
              />
            ) : (
              <Button
                type="primary"
                disabled={!file || busy}
                onClick={() => void upload(true)}
                text={busy ? 'Проверка…' : 'Проверить файл'}
              />
            )}
          </>
        )
      }
    >
      {available.length > 1 && (
        <Field label="Что импортируем">
          {(id) => (
            <Select
              id={id}
              value={kind.key}
              disabled={busy || stage === 'done'}
              options={available.map((candidate) => ({
                value: candidate.key,
                label: candidate.label,
              }))}
              onChange={(event) => {
                setSelected(event.target.value as ImportKindKey);
                reset();
              }}
            />
          )}
        </Field>
      )}

      <div className={styles.spec}>
        <div className={styles.columns}>
          <span className={styles.specLabel}>Колонки</span> {kind.columns}
        </div>
        <p className={styles.consequence}>{kind.consequence}</p>
      </div>

      {/* A styled label rather than a styled input: the native control cannot be
          restyled across browsers, so it is hidden and the label drives it. */}
      <div className={styles.picker}>
        <input
          id="import-file"
          type="file"
          className={styles.fileInput}
          accept=".xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          disabled={busy || stage === 'done'}
          onChange={(event) => pickFile(event.target.files?.[0] ?? null)}
        />
        <label htmlFor="import-file" className={styles.fileButton}>
          <Icon glyph={LuUpload} size={16} strokeWidth={2} />
          {file ? 'Выбрать другой файл' : 'Выбрать файл'}
        </label>
        <span className={styles.fileName}>
          {file ? (
            <>
              <Icon glyph={LuFileSpreadsheet} size={14} /> {file.name}
            </>
          ) : (
            'Файл не выбран'
          )}
        </span>
      </div>

      {error && <FormError>{error}</FormError>}

      {summary && (
        <div className={styles.report}>
          <div className={styles.reportHead}>
            {stage === 'done' ? (
              <Tag tone="success">Импортировано</Tag>
            ) : (
              <Tag tone="accent">Предварительный просмотр</Tag>
            )}
            {stage === 'previewed' && (
              <span className={styles.reportNote}>Ничего ещё не записано.</span>
            )}
          </div>

          <div className={styles.counts}>
            {summary.counts.map((count) => (
              <div key={count.label} className={styles.count}>
                <span className={styles.countValue}>{count.value}</span>
                <span className={styles.countLabel}>{count.label}</span>
              </div>
            ))}
            {summary.totalValue !== undefined && (
              <div className={styles.count}>
                <span className={styles.countValue}>{formatMoney(summary.totalValue)}</span>
                <span className={styles.countLabel}>На сумму</span>
              </div>
            )}
          </div>

          {/* The reason the preview exists. A misspelling in the file arrives
              here as a brand-new client or item, sitting next to the one it
              should have matched. */}
          {summary.invented
            .filter((group) => group.names.length > 0)
            .map((group) => (
              <div key={group.label} className={styles.invented}>
                <div className={styles.inventedHead}>
                  <Icon glyph={LuTriangleAlert} size={14} />
                  {group.label} ({group.names.length}) — проверьте на опечатки
                </div>
                <div className={styles.names}>
                  {group.names.map((name) => (
                    <Tag key={name}>{name}</Tag>
                  ))}
                </div>
              </div>
            ))}

          {problems.length > 0 && (
            <div className={styles.problems}>
              <div className={styles.problemsHead}>Строки с замечаниями ({problems.length})</div>
              <ul className={styles.problemList}>
                {problems.map((row) => (
                  <li key={row.row} className={styles.problem}>
                    {/* The Excel row number, so somebody can go and look at it. */}
                    <span className={styles.problemRow}>Строка {row.row}</span>
                    <span className={styles.problemWho}>{describeRow(row)}</span>
                    <span className={row.error ? styles.problemError : styles.problemWarning}>
                      {row.error ?? row.warning}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {stage === 'previewed' && (
            <p className={styles.doubling}>
              Повторный импорт того же файла удвоит эти цифры — система не отличает его от нового
              файла за следующий период.
            </p>
          )}
        </div>
      )}
    </Dialog>
  );
}

export default observer(ImportDialog);
