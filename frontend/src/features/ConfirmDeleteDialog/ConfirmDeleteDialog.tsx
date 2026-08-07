import type { ReactNode } from 'react';
import { useState } from 'react';

import { describeError } from '../../shared/lib/errors.ts';
import Button from '../../shared/ui/Button/Button.tsx';
import Dialog from '../../shared/ui/Dialog/Dialog.tsx';
import FormError from '../../shared/ui/FormError/FormError.tsx';
import styles from './ConfirmDeleteDialog.module.css';

interface IConfirmDeleteDialog {
  /** What is being removed, e.g. «Удалить клиента?». */
  title: string;
  /** The record itself — the name, the date, the sum — so the wrong row is
   *  caught here rather than after it is gone. */
  children: ReactNode;
  /** What else changes. Shown as a warning, omitted when nothing does. */
  consequence?: string;
  confirmText?: string;
  /** Rejects to refuse. The dialog stays open and reports why. */
  onConfirm: () => Promise<void>;
  onClose: () => void;
}

/**
 * The one gate in front of every delete in the app.
 *
 * It spends its space on which record is about to go and what that changes,
 * rather than asking «вы уверены?» about nothing in particular — the API has no
 * undo, and re-creating a record gets it a new id.
 *
 * A refusal is an ordinary outcome here, not an exception: withdrawing a
 * delivery whose goods have since been sold answers `409`, and its message
 * names the quantities actually on the shelf. So the dialog holds its ground on
 * failure and shows that message, instead of closing over a delete that never
 * happened.
 */
export default function ConfirmDeleteDialog({
  title,
  children,
  consequence,
  confirmText = 'Удалить',
  onConfirm,
  onClose,
}: IConfirmDeleteDialog) {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    if (deleting) return;
    setDeleting(true);
    setError(null);
    try {
      await onConfirm();
    } catch (cause) {
      setError(describeError(cause, 'Не удалось удалить запись'));
      setDeleting(false);
    }
    // No `finally`: on success the caller closes this dialog or navigates away,
    // and clearing the flag on an unmounted component is a warning for nothing.
  };

  return (
    <Dialog
      narrow
      title={title}
      onClose={onClose}
      actions={
        <>
          <Button type="secondary" text="Отмена" disabled={deleting} onClick={onClose} />
          <Button
            type="danger"
            text={deleting ? 'Удаление…' : confirmText}
            disabled={deleting}
            onClick={() => void confirm()}
          />
        </>
      }
    >
      <div className={styles.record}>{children}</div>
      {consequence && <p className={styles.consequence}>{consequence}</p>}
      {error ? <FormError>{error}</FormError> : <p className={styles.note}>Это действие нельзя отменить.</p>}
    </Dialog>
  );
}
