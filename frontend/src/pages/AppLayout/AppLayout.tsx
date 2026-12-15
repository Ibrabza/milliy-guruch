import { observer } from 'mobx-react-lite';
import type { CSSProperties } from 'react';
import { useEffect, useMemo, useState } from 'react';
import type { IconType } from 'react-icons';
import {
  LuBanknote,
  LuChartPie,
  LuEllipsis,
  LuHardHat,
  LuHistory,
  LuLayoutDashboard,
  LuLogOut,
  LuPackage,
  LuPackagePlus,
  LuReceipt,
  LuSearch,
  LuShoppingCart,
  LuTruck,
  LuUser,
  LuUsers,
  LuWheat,
} from 'react-icons/lu';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router';

import { formatMoney, formatQty } from '../../shared/lib/format.ts';
import { routes } from '../../shared/lib/routes.ts';
import CommandPalette, { type PaletteEntry } from '../../shared/ui/CommandPalette/CommandPalette.tsx';
import Icon from '../../shared/ui/Icon/Icon.tsx';
import Preferences from '../../shared/ui/Preferences/Preferences.tsx';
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
  { to: routes.overview, label: 'Обзор', glyph: LuLayoutDashboard },
  { to: routes.warehouse, label: 'Склад', glyph: LuPackage },
  { to: routes.sales, label: 'Продажи', glyph: LuReceipt },
  { to: routes.clients, label: 'Клиенты', glyph: LuUsers },
  { to: routes.suppliers, label: 'Поставщики', glyph: LuTruck },
  { to: routes.staff, label: 'Сотрудники', glyph: LuHardHat },
  { to: routes.expenses, label: 'Расходы', glyph: LuBanknote },
];

/** Admins only (root permission): the figures and the change log. Last, because
    they are for looking back over the work, not for doing it. */
const ADMIN_NAV: NavEntry[] = [
  { to: routes.stats, label: 'Статистика', glyph: LuChartPie },
  { to: routes.logs, label: 'Журнал', glyph: LuHistory },
];

/** The sections the bottom bar folds into «Ещё». */
const MORE = [
  { to: routes.suppliers, label: 'Поставщики' },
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
    to: routes.suppliers,
    label: 'Ещё',
    glyph: LuEllipsis,
    covers: [routes.expenses, routes.staff, routes.stats, routes.logs],
  },
];

/** «Доброе утро» until noon, then day, then evening — by the user's own clock. */
function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 5) return 'Доброй ночи';
  if (hour < 12) return 'Доброе утро';
  if (hour < 18) return 'Добрый день';
  return 'Добрый вечер';
}

const TODAY_FORMAT = new Intl.DateTimeFormat('ru-RU', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
});

/** Ctrl+K on Windows and Linux, ⌘K on a Mac — shown as the user will press it. */
const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** Prefix matching on whole segments, so `/sales` never lights up `/salesman`. */
function isUnder(pathname: string, root: string): boolean {
  return pathname === root || pathname.startsWith(`${root}/`);
}

function join(...classes: (string | false | undefined)[]): string {
  return classes.filter(Boolean).join(' ');
}

/** «Иван Петров» → «ИП»; an address falls back to its first letter. */
function initials(name: string): string {
  const parts = name.split(/[\s@.]+/).filter(Boolean);
  const letters = parts.length > 1 ? parts[0][0] + parts[1][0] : (parts[0]?.[0] ?? '?');
  return letters.toUpperCase();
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
  const { data, auth, warehouse, clients } = useStore();
  const { width, isDragging, handleProps } = useSidebarWidth();
  const { pathname } = useLocation();
  const nav = useMemo(() => (auth.isRoot ? [...NAV, ...ADMIN_NAV] : NAV), [auth.isRoot]);
  const more = useMemo(
    () => (auth.isRoot ? [...MORE, ...ADMIN_NAV.map(({ to, label }) => ({ to, label }))] : MORE),
    [auth.isRoot],
  );
  const navigate = useNavigate();
  const [paletteOpen, setPaletteOpen] = useState(false);

  useEffect(() => {
    void data.load();
  }, [data]);

  // Ctrl/⌘ K from anywhere in the app, including from inside a text field.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const paletteEntries = useMemo<PaletteEntry[]>(() => {
    if (!paletteOpen) return [];
    const go = (to: string) => () => void navigate(to);
    const actions: PaletteEntry[] = [
      { id: 'a-sale', group: 'Действия', label: 'Новая продажа', glyph: LuShoppingCart, run: go(routes.newSale) },
    ];
    if (auth.canSeePurchasing) {
      actions.push({
        id: 'a-income',
        group: 'Действия',
        label: 'Добавить приход на склад',
        glyph: LuPackagePlus,
        run: go(routes.addIncome()),
      });
    }
    return [
      ...actions,
      ...nav.map((entry) => ({
        id: `n-${entry.to}`,
        group: 'Разделы',
        label: entry.label,
        glyph: entry.glyph,
        run: go(entry.to),
      })),
      ...warehouse.sortedItems.map((item) => ({
        id: `i-${item.id}`,
        group: 'Товары',
        label: item.name,
        hint: `Остаток: ${formatQty(item.quantity, item.unit)}`,
        glyph: LuPackage,
        run: go(routes.item(item.id)),
      })),
      ...clients.rows.map((row) => ({
        id: `c-${row.client.id}`,
        group: 'Клиенты',
        label: row.client.name,
        hint: [row.client.phone, row.balance.loan > 0 ? `долг ${formatMoney(row.balance.loan)}` : '']
          .filter(Boolean)
          .join(' · '),
        glyph: LuUser,
        run: go(routes.client(row.client.id)),
      })),
      ...data.suppliers.map((supplier) => ({
        id: `s-${supplier.id}`,
        group: 'Поставщики',
        label: supplier.name,
        hint: supplier.phone,
        glyph: LuTruck,
        run: go(routes.supplier(supplier.id)),
      })),
    ];
  }, [paletteOpen, navigate, nav, auth.canSeePurchasing, warehouse.sortedItems, clients.rows, data.suppliers]);

  const inMore = more.some((section) => isUnder(pathname, section.to));
  const firstName = auth.user?.full_name.trim().split(/\s+/)[0] ?? '';
  const todayLabel = TODAY_FORMAT.format(new Date());

  const searchButton = (
    <button
      type="button"
      className={styles.searchButton}
      onClick={() => setPaletteOpen(true)}
      aria-keyshortcuts={IS_MAC ? 'Meta+K' : 'Control+K'}
    >
      <Icon glyph={LuSearch} size={20} strokeWidth={1.75} />
      <span className={styles.searchLabel}>Поиск</span>
      <span className={styles.searchHint}>товары, клиенты, разделы</span>
      <kbd className={styles.kbd}>{IS_MAC ? '⌘ K' : 'Ctrl K'}</kbd>
    </button>
  );
  const name = auth.displayName;
  // The address only earns its own line when the name above it is not already it.
  const secondary = auth.user && auth.user.full_name.trim() ? auth.user.email : undefined;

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
          <div aria-hidden className={styles.markSmall}>
            <Icon glyph={LuWheat} size={16} strokeWidth={2} />
          </div>
          Milliy Guruch
        </div>
        <div className={styles.topbarAccount}>
          <button
            type="button"
            className={styles.topbarIcon}
            onClick={() => setPaletteOpen(true)}
            aria-label="Поиск"
            title="Поиск"
          >
            <Icon glyph={LuSearch} size={20} strokeWidth={1.75} />
          </button>
          <Preferences compact />
          <span aria-hidden className={styles.avatarSmall} title={name}>
            {initials(name)}
          </span>
          <button
            type="button"
            className={styles.logout}
            onClick={() => void auth.logout()}
            title="Выйти из системы"
          >
            <Icon glyph={LuLogOut} size={18} strokeWidth={1.75} />
            Выйти
          </button>
        </div>
      </header>

      <div className={styles.sidebar}>
        <div className={styles.brand}>
          <div aria-hidden className={styles.mark}>
            <Icon glyph={LuWheat} size={20} strokeWidth={2} />
          </div>
          <div className={styles.brandText}>
            <span className={styles.brandName}>Milliy Guruch</span>
            <span className={styles.brandSub}>MChJ · управление</span>
          </div>
        </div>

        <div className={styles.navHeading}>Меню</div>
        <nav className={styles.nav}>
          {nav.map((entry) => (
            <NavLink
              key={entry.to}
              to={entry.to}
              className={({ isActive }) => join(styles.navItem, isActive && styles.navItemActive)}
            >
              <Icon glyph={entry.glyph} size={20} strokeWidth={1.75} />
              <span className={styles.navLabel}>{entry.label}</span>
            </NavLink>
          ))}
        </nav>

        <div className={styles.account}>
          <div className={styles.accountCard}>
            <span aria-hidden className={styles.avatar}>
              {initials(name)}
            </span>
            <div className={styles.accountText}>
              <span className={styles.username} title={name}>
                {name}
              </span>
              {secondary && (
                <span className={styles.userEmail} title={secondary}>
                  {secondary}
                </span>
              )}
            </div>
          </div>
          <button
            type="button"
            className={styles.logoutWide}
            onClick={() => void auth.logout()}
          >
            <Icon glyph={LuLogOut} size={18} strokeWidth={1.75} />
            Выйти из системы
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

      <div className={styles.main}>
      {/* Desktop only: who and when on the left, search and display on the right. */}
      <header className={styles.desktopBar}>
        <div className={styles.hello}>
          <span className={styles.helloTitle}>
            {greeting()}
            {firstName ? `, ${firstName}` : ''}
          </span>
          <span className={styles.helloDate}>{todayLabel}</span>
        </div>
        {searchButton}
        <Preferences />
      </header>

      <div className={styles.content}>
        {/* Phone only, and only inside «Ещё»: the sections the bottom tab stands
            for, so the page it opens onto is not a dead end. */}
        {inMore && (
          <nav className={styles.sectionTabs} aria-label="Другие разделы">
            {more.map((section) => (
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
          <p className={styles.status} role="status">
            <span aria-hidden className={styles.spinner} />
            Загрузка данных…
          </p>
        ) : (
          <Outlet />
        )}
      </div>
      </div>

      {paletteOpen && (
        <CommandPalette entries={paletteEntries} onClose={() => setPaletteOpen(false)} />
      )}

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
