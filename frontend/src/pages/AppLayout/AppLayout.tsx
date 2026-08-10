import { observer } from 'mobx-react-lite';
import type { CSSProperties } from 'react';
import { useEffect } from 'react';
import type { IconType } from 'react-icons';
import { LuBanknote, LuHardHat, LuPackage, LuReceipt, LuTruck, LuUsers } from 'react-icons/lu';
import { NavLink, Outlet } from 'react-router';

import { routes } from '../../shared/lib/routes.ts';
import Icon from '../../shared/ui/Icon/Icon.tsx';
import { useStore } from '../../stores/useStore.ts';
import styles from './AppLayout.module.css';
import { SIDEBAR_MAX, SIDEBAR_MIN, useSidebarWidth } from './useSidebarWidth.ts';

interface NavEntry {
  to: string;
  label: string;
  glyph: IconType;
}

/**
 * Flat rather than grouped: six is still a glance, and every section is one
 * click from every other. The order runs goods in, goods out, then the money
 * either side of them — Поставщики sits beside Клиенты because they are the
 * same screen with the debt pointing the other way.
 */
const NAV: NavEntry[] = [
  { to: routes.warehouse, label: 'Склад', glyph: LuPackage },
  { to: routes.sales, label: 'Продажи', glyph: LuReceipt },
  { to: routes.clients, label: 'Клиенты', glyph: LuUsers },
  { to: routes.suppliers, label: 'Поставщики', glyph: LuTruck },
  { to: routes.staff, label: 'Сотрудники', glyph: LuHardHat },
  { to: routes.expenses, label: 'Расходы', glyph: LuBanknote },
];

/**
 * The persistent frame: fixed left rail, scrolling content well.
 *
 * The rail highlights a section across all of its pages, not just its index —
 * an item's detail page still belongs to Склад — which `NavLink`'s default
 * prefix matching gives for free because the section paths nest.
 */
function AppLayout() {
  const { data, auth } = useStore();
  const { width, isDragging, handleProps } = useSidebarWidth();

  useEffect(() => {
    void data.load();
  }, [data]);

  return (
    <div
      className={styles.shell}
      // Passed as a custom property so the rail's width and the handle's
      // position stay a single source of truth in CSS.
      style={{ '--sidebar-width': `${width}px` } as CSSProperties}
    >
      <div className={styles.sidebar}>
        <div className={styles.brand}>
          <div aria-hidden className={styles.mark} />
          Milliy Guruch MChJ
        </div>

        <nav className={styles.nav}>
          {NAV.map((entry) => (
            <NavLink
              key={entry.to}
              to={entry.to}
              className={({ isActive }) =>
                [styles.navItem, isActive ? styles.navItemActive : ''].filter(Boolean).join(' ')
              }
            >
              <Icon glyph={entry.glyph} size={18} strokeWidth={1.75} />
              {entry.label}
            </NavLink>
          ))}
        </nav>

        <div className={styles.account}>
          <span className={styles.username} title={auth.user?.email}>
            {auth.displayName}
          </span>
          <button type="button" className={styles.logout} onClick={() => void auth.logout()}>
            Выйти
          </button>
        </div>
      </div>

      <div
        {...handleProps}
        className={[styles.resizer, isDragging ? styles.resizerActive : '']
          .filter(Boolean)
          .join(' ')}
        // `separator` with a value is the role for a moveable pane divider;
        // it is what tells a screen reader this edge can be moved and where
        // it currently sits.
        role="separator"
        aria-orientation="vertical"
        aria-label="Ширина боковой панели"
        aria-valuenow={width}
        aria-valuemin={SIDEBAR_MIN}
        aria-valuemax={SIDEBAR_MAX}
        tabIndex={0}
      />

      <div className={styles.content}>
        {data.error ? (
          <p className={styles.error}>{data.error}</p>
        ) : data.loading ? (
          <p className={styles.status}>Загрузка…</p>
        ) : (
          <Outlet />
        )}
      </div>
    </div>
  );
}

export default observer(AppLayout);
