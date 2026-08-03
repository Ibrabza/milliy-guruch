import type { ReactNode } from 'react';
import { LuArrowLeft } from 'react-icons/lu';

import Button from '../Button/Button.tsx';
import Icon from '../Icon/Icon.tsx';
import styles from './PageHeader.module.css';

interface IBackLink {
  label: string;
  onClick: () => void;
}

/** The "← Назад" control that opens every detail and form page. */
export function BackLink({ label, onClick }: IBackLink) {
  return (
    <Button type="ghost" className={styles.back} onClick={onClick}>
      <Icon glyph={LuArrowLeft} size={16} strokeWidth={2} />
      {label}
    </Button>
  );
}

/** Section heading above the history tables on the detail pages. */
export function SectionTitle({ children }: { children: ReactNode }) {
  return <h4 className={styles.sectionTitle}>{children}</h4>;
}

interface IPageHeader {
  title: string;
  /** Sits inline beside the title — the low-stock flag on an item. */
  badge?: ReactNode;
  /** Buttons on the right of the title row. */
  actions?: ReactNode;
  /** Muted line under the header, e.g. a sale's date and phone number. */
  subtitle?: ReactNode;
}

export default function PageHeader({ title, badge, actions, subtitle }: IPageHeader) {
  return (
    <>
      <div className={[styles.header, subtitle ? styles.tight : ''].filter(Boolean).join(' ')}>
        <div className={styles.titleGroup}>
          <h1 className={styles.title}>{title}</h1>
          {badge}
        </div>
        {actions && <div className={styles.actions}>{actions}</div>}
      </div>
      {subtitle && <div className={styles.subtitle}>{subtitle}</div>}
    </>
  );
}
