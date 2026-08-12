import { observer } from 'mobx-react-lite';
import type { CSSProperties } from 'react';
import { useEffect } from 'react';
import type { IconType } from 'react-icons';
import {
  LuBanknote,
  LuBuilding2,
  LuHardHat,
  LuPackage,
  LuReceipt,
  LuTruck,
  LuUsers,
} from 'react-icons/lu';
import { NavLink, Outlet, useLocation } from 'react-router';

import { routes } from '../../shared/lib/routes.ts';
import Icon from '../../shared/ui/Icon/Icon.tsx';
import { useStore } from '../../stores/useStore.ts';
import styles from './AppLayout.module.css';
import { SIDEBAR_MAX, SIDEBAR_MIN, useSidebarWidth } from './useSidebarWidth.ts';

interface NavEntry {
  to: string;
  label: string;
  glyph: IconType;
  /** Further section roots this entry stays lit for. */
  covers?: readonly string[];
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

/** The two sections the bottom bar folds into «Компания». */
const COMPANY = [
  { to: routes.expenses, label: 'Расходы' },
  { to: routes.staff, label: 'Сотрудники' },
];

/**
 * The same sections across a phone, where six tabs would be six thumbnails of
 * text. Расходы and Сотрудники are the one pair that answers to a single idea —
 * what the company itself costs — so they ride behind «Компания» and swap with
 * the tabs at the top of the page instead.
 */
const BOTTOM_NAV: NavEntry[] = [
  ...NAV.slice(0, 4),
  {
    to: routes.expenses,
    label: 'Компания',
    glyph: LuBuilding2,
    covers: [routes.staff],
  },
];

/** Prefix matching on whole segments, so `/sales` never lights up `/salesman`. */
function isUnder(pathname: string, root: string): boolean {
  return pathname === root || pathname.startsWith(`${root}/`);
}

function join(...classes: (string | false | undefined)[]): string {
  return classes.filter(Boolean).join(' ');
}

/**
 * The persistent frame.
 *
 * Two shapes of the same thing: a fixed left rail beside a scrolling content
 * well on a wide screen, and above 900px that is what renders. Below it the rail
 * would eat a third of the screen, so navigation moves to a bar under the
 * thumb and the account line to a slim bar on top — both laid out here and
 * shown or hidden entirely in CSS, so there is one tree and no width to measure
 * in JavaScript.
 *
 * The rail highlights a section across all of its pages, not just its index —
 * an item's detail page still belongs to Склад — which `NavLink`'s default
 * prefix matching gives for free because the section paths nest.
 */
function AppLayout() {
  const { data, auth } = useStore();
  const { width, isDragging, handleProps } = useSidebarWidth();
  const { pathname } = useLocation();

  useEffect(() => {
    void data.load();
  }, [data]);

  const inCompany = COMPANY.some((section) => isUnder(pathname, section.to));

  return (
    <div
      className={styles.shell}
      // Passed as a custom property so the rail's width and the handle's
      // position stay a single source of truth in CSS.
      style={{ '--sidebar-width': `${width}px` } as CSSProperties}
    >
      {/* Phone only: what the rail's head and foot say, on one line. */}
      <header className={styles.topbar}>
        <div className={styles.topbarBrand}>
          <div aria-hidden className={styles.markSmall} />
          Milliy Guruch
        </div>
        <div className={styles.topbarAccount}>
          <span className={styles.username} title={auth.user?.email}>
            {auth.displayName}
          </span>
          <button type="button" className={styles.logout} onClick={() => void auth.logout()}>
            Выйти
          </button>
        </div>
      </header>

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
              className={({ isActive }) => join(styles.navItem, isActive && styles.navItemActive)}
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
        className={join(styles.resizer, isDragging && styles.resizerActive)}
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
        {/* Phone only, and only inside Компания: the pair the bottom tab stands
            for, so the section it opens onto is not a dead end. */}
        {inCompany && (
          <nav className={styles.sectionTabs} aria-label="Разделы компании">
            {COMPANY.map((section) => (
              <NavLink
                key={section.to}
                to={section.to}
                className={({ isActive }) =>
                  join(styles.sectionTab, isActive && styles.sectionTabActive)
                }
              >
                {section.label}
              </NavLink>
            ))}
          </nav>
        )}

        {data.error ? (
          <p className={styles.error}>{data.error}</p>
        ) : data.loading ? (
          <p className={styles.status}>Загрузка…</p>
        ) : (
          <Outlet />
        )}
      </div>

      {/* Phone only. Not a `NavLink` `isActive`, because «Компания» has to stay
          lit on two section roots and that is one section more than the prefix
          match knows about. */}
      <nav className={styles.bottombar} aria-label="Разделы">
        {BOTTOM_NAV.map((entry) => {
          const active = [entry.to, ...(entry.covers ?? [])].some((root) =>
            isUnder(pathname, root),
          );

          return (
            <NavLink
              key={entry.label}
              to={entry.to}
              aria-current={active ? 'page' : undefined}
              className={join(styles.navTab, active && styles.navTabActive)}
            >
              <span className={styles.navTabIcon}>
                <Icon glyph={entry.glyph} size={20} strokeWidth={1.75} />
              </span>
              <span className={styles.navTabLabel}>{entry.label}</span>
            </NavLink>
          );
        })}
      </nav>
    </div>
  );
}

export default observer(AppLayout);
