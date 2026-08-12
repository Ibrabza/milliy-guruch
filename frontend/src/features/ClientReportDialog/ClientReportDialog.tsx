import { observer } from 'mobx-react-lite';
import { useEffect, useState } from 'react';
import { LuDownload } from 'react-icons/lu';

import type { Client, SalesReport } from '../../shared/api/types.ts';
import { describeError } from '../../shared/lib/errors.ts';
import { formatMoney, today } from '../../shared/lib/format.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import buttonStyles from '../../shared/ui/Button/Button.module.css';
import Dialog from '../../shared/ui/Dialog/Dialog.tsx';
import Field from '../../shared/ui/Field/Field.tsx';
import FormError from '../../shared/ui/FormError/FormError.tsx';
import Icon from '../../shared/ui/Icon/Icon.tsx';
import Input from '../../shared/ui/Input/Input.tsx';
import { useStore } from '../../stores/useStore.ts';
import styles from './ClientReportDialog.module.css';

/** The first of the month the given date falls in, as `YYYY-MM-DD`. */
function startOfMonth(iso: string): string {
  return `${iso.slice(0, 7)}-01`;
}

/**
 * A loaded period, tagged with the range it answers.
 *
 * The tag is what makes a spinner unnecessary: a preview whose range no longer
 * matches the form is simply not the answer to what is on screen yet.
 */
interface Preview {
  from: string;
  to: string;
  report: SalesReport | null;
  error: string | null;
}

/**
 * Счёт-сверка: what one client bought over a period, as a spreadsheet.
 *
 * The period opens on the current month rather than empty. Both bounds are
 * required by the API and there is no "all time", so an empty form would make
 * every visit start with the same two clicks — and the month to date is the
 * range people actually ask for.
 *
 * Nothing is assembled in the browser. The server renders the table and the
 * .xlsx from a single query, so the figures on screen and the figures in the
 * customer's copy cannot drift apart; this screen picks the range, shows what
 * the period contains, and points a link at the file.
 */
function ClientReportDialog({ client, onClose }: { client: Client; onClose: () => void }) {
  const { clients } = useStore();
  const [from, setFrom] = useState(() => startOfMonth(today()));
  const [to, setTo] = useState(today);
  const [preview, setPreview] = useState<Preview | null>(null);

  // A reversed range is a `400` from the API rather than an empty table — zero
  // rows would read as "this client bought nothing", which is a very different
  // statement to hand somebody. Caught here so it never becomes a request.
  const reversed = from !== '' && to !== '' && from > to;
  const rangeIsValid = from !== '' && to !== '' && !reversed;

  /**
   * The preview.
   *
   * Not decoration: it is what tells the person at the counter that the period
   * they typed actually contains something before they send it to a customer.
   *
   * The answer carries the range it was fetched for, and nothing is written to
   * state until one arrives — so "still loading" is derived from the two not
   * matching rather than tracked by a flag the effect has to set on its way
   * past. `stale` then drops a reply to a range that has already been retyped,
   * which two quick edits to the date fields otherwise deliver out of order.
   */
  useEffect(() => {
    if (!rangeIsValid) return;

    let stale = false;

    clients
      .loadReport(client.id, { from, to })
      .then((report) => {
        if (!stale) setPreview({ from, to, report, error: null });
      })
      .catch((cause: unknown) => {
        if (stale) return;
        const message = describeError(cause, 'Не удалось загрузить продажи за период');
        setPreview({ from, to, report: null, error: message });
      });

    return () => {
      stale = true;
    };
  }, [clients, client.id, from, to, rangeIsValid]);

  const current = preview?.from === from && preview.to === to ? preview : null;
  const loading = rangeIsValid && current === null;

  const href = rangeIsValid ? clients.reportUrl(client.id, { from, to }) : '';

  return (
    <Dialog
      title="Счёт-сверка"
      description={`Продажи ${client.name} за период — построчно, с итоговой суммой.`}
      onClose={onClose}
      actions={
        <>
          <Button type="secondary" text="Отмена" onClick={onClose} />
          {rangeIsValid ? (
            // A plain link, not a fetch. The .xlsx is an authenticated GET, so
            // the browser sends the session cookie by itself and handles the
            // transfer, the filename from Content-Disposition and the progress
            // — all of which a blob download would reimplement and lose.
            <a
              href={href}
              download
              className={[buttonStyles.button, buttonStyles.primary, styles.download].join(' ')}
              onClick={onClose}
            >
              <Icon glyph={LuDownload} size={16} strokeWidth={2} />
              Скачать счёт-сверка
            </a>
          ) : (
            // An anchor cannot be disabled, so the unusable state is a button
            // wearing the same clothes rather than a link that goes nowhere.
            <Button type="primary" disabled>
              <Icon glyph={LuDownload} size={16} strokeWidth={2} />
              Скачать счёт-сверка
            </Button>
          )}
        </>
      }
    >
      <div className={styles.range}>
        <Field label="С">
          {(id) => (
            <Input
              id={id}
              type="date"
              autoFocus
              value={from}
              onChange={(event) => setFrom(event.target.value)}
            />
          )}
        </Field>
        <Field label="По">
          {(id) => (
            <Input
              id={id}
              type="date"
              value={to}
              onChange={(event) => setTo(event.target.value)}
            />
          )}
        </Field>
      </div>

      {/* Both bounds count as inside the period. Said once, here, because it is
          the difference between a statement that includes the last day of the
          month and one that quietly stops on the 30th. */}
      <p className={styles.note}>Обе даты включаются в период.</p>

      {reversed ? (
        <FormError>Начало периода позже его конца.</FormError>
      ) : loading ? (
        <p className={styles.status}>Загрузка…</p>
      ) : current?.error ? (
        <FormError>{current.error}</FormError>
      ) : current?.report ? (
        current.report.totals.rows === 0 ? (
          <p className={styles.status}>За этот период продаж не было.</p>
        ) : (
          <div className={styles.totals}>
            <span className={styles.totalsLabel}>
              {current.report.totals.rows} {rowsNoun(current.report.totals.rows)}
            </span>
            <span className={styles.totalsValue}>{formatMoney(current.report.totals.total)}</span>
          </div>
        )
      ) : null}
    </Dialog>
  );
}

/** «1 позиция», «2 позиции», «5 позиций» — Russian counts three ways. */
function rowsNoun(count: number): string {
  const mod100 = count % 100;
  if (mod100 >= 11 && mod100 <= 14) return 'позиций';
  switch (count % 10) {
    case 1:
      return 'позиция';
    case 2:
    case 3:
    case 4:
      return 'позиции';
    default:
      return 'позиций';
  }
}

export default observer(ClientReportDialog);
