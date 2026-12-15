import type { KeyboardEvent, MouseEvent, ReactNode } from 'react';
import { LuPencil, LuTrash2 } from 'react-icons/lu';

import Button from '../Button/Button.tsx';
import Icon from '../Icon/Icon.tsx';
import { Td, Th } from '../Table/Table.tsx';
import styles from './RowActions.module.css';

interface IRowActions {
  onEdit: () => void;
  onDelete: () => void;
  /**
   * What is being acted on, as it reads after a verb: «продажу», «клиента».
   * It becomes the buttons' accessible names, because a table of identical
   * pencils tells a screen-reader user nothing about which row they are on.
   */
  subject: string;
}

/**
 * The edit and delete controls that sit at the end of a record's row.
 *
 * Render this only where the signed-in user may use it — `auth.isRoot`. The
 * check belongs at the call site rather than in here so the column's header
 * disappears with its cells; a component that returned `null` would leave an
 * empty column standing in every table.
 */
export default function RowActions({ onEdit, onDelete, subject }: IRowActions) {
  // Most of these rows navigate when clicked. Acting on a row is not visiting
  // it, so neither the click nor the Enter/Space that a keyboard user presses
  // on these buttons is allowed to reach the row behind them.
  const contain = (event: MouseEvent | KeyboardEvent) => {
    event.stopPropagation();
  };

  return (
    <div className={styles.actions} onClick={contain} onKeyDown={contain}>
      {/* `title` as well as `aria-label`: an icon on its own is a guess for
          someone who does not use apps all day, and the tooltip answers it. */}
      <Button
        type="icon"
        aria-label={`Редактировать ${subject}`}
        title="Редактировать"
        onClick={onEdit}
      >
        <Icon glyph={LuPencil} size={18} strokeWidth={1.75} />
      </Button>
      <Button
        type="icon"
        className={styles.delete}
        aria-label={`Удалить ${subject}`}
        title="Удалить"
        onClick={onDelete}
      >
        <Icon glyph={LuTrash2} size={18} strokeWidth={1.75} />
      </Button>
    </div>
  );
}

/**
 * The header cell above the actions column.
 *
 * Visibly blank — a label over two icons would be noise in a row of shouted
 * column names — but not blank to a screen reader, which announces this cell
 * every time it reads one of the buttons below it.
 */
export function ActionsHeader() {
  return (
    <Th className={styles.column}>
      <span className={styles.srOnly}>Действия</span>
    </Th>
  );
}

/** The matching body cell, so a row's actions line up under the header. */
export function ActionsCell({ children }: { children: ReactNode }) {
  return <Td className={styles.column}>{children}</Td>;
}
