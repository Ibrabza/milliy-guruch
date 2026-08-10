import { LuChevronLeft, LuChevronRight } from 'react-icons/lu';

import type { ListMeta } from '../../api/pagination.ts';
import Button from '../Button/Button.tsx';
import Icon from '../Icon/Icon.tsx';
import styles from './Pagination.module.css';

interface IPagination {
  meta: ListMeta;
  onPage: (page: number) => void;
  /** What is being counted, in the genitive: «расходов», «сотрудников». */
  noun: string;
}

/**
 * Previous / next, with the range in words between them.
 *
 * Not a numbered pager: the lists it serves are searched and filtered rather
 * than browsed, so "page 7" is not a place anybody is trying to reach — but
 * "217 расходов" is a number they want to see, and it is the one thing a
 * numbered pager buries.
 *
 * Renders nothing at all when everything fits on one page, so a five-row table
 * is not followed by a control that can do nothing.
 */
export default function Pagination({ meta, onPage, noun }: IPagination) {
  if (meta.totalPages <= 1) return null;

  const first = (meta.page - 1) * meta.pageSize + 1;
  const last = Math.min(meta.page * meta.pageSize, meta.total);

  return (
    <div className={styles.bar}>
      <span className={styles.range}>
        {first}–{last} из {meta.total} {noun}
      </span>

      <div className={styles.controls}>
        <Button
          type="secondary"
          className={styles.step}
          aria-label="Предыдущая страница"
          disabled={meta.page <= 1}
          onClick={() => onPage(meta.page - 1)}
        >
          <Icon glyph={LuChevronLeft} size={16} />
        </Button>
        <span className={styles.page}>
          {meta.page} / {meta.totalPages}
        </span>
        <Button
          type="secondary"
          className={styles.step}
          aria-label="Следующая страница"
          disabled={meta.page >= meta.totalPages}
          onClick={() => onPage(meta.page + 1)}
        >
          <Icon glyph={LuChevronRight} size={16} />
        </Button>
      </div>
    </div>
  );
}
