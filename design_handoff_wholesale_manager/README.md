# Handoff: Wholesaler Management System

## Overview
A management app for a wholesaler covering three areas: **Warehouse** (inventory + income/restock logging), **Sales** (sales transactions tied to clients), and **Clients** (contacts with running loan/paid balances). All UI copy is in Russian. Currency is UZS ("сум").

## About the Design Files
The bundled files are a **design reference built in HTML** (a single-file interactive prototype: `Wholesale Manager.dc.html`, plus its design-system assets in `_ds/`). This is not production code to copy directly — the task is to **recreate this design in the target codebase's existing environment** (React, Vue, mobile native, etc.), using its established patterns, state management, and libraries. If no environment/framework exists yet for this project, pick the one best suited (e.g. React + a backend/API layer, since this app needs persistent data) and implement the designs there.

The prototype currently runs entirely in-memory (no backend, no persistence) — a real implementation needs a database and API for items, incomes, sales, clients, and payments.

## Fidelity
**High-fidelity**: colors, typography, spacing, and component styling come directly from the attached "Industry" design system (see Design Tokens below) and should be matched closely. Copy/text strings should be reused verbatim (Russian).

## Design System
Everything is styled using the **Industry** design system (`_ds/industry-*/styles.css`): a wireframe aesthetic — steel-blue accent on a light ground, Barlow Condensed headings over Barlow body text, square-cornered "blueprint" cards with `+` corner registration marks, hairline borders, thin-stroke icons (Lucide, stroke-width 1.5). See `_ds/industry-*/readme.md` for the full guide and `_ds/industry-*/styles.css` for the token values (CSS custom properties: `--color-*`, `--font-*`, `--space-*`, `--radius-*`, `--shadow-*`).

## Auth
- **Login only, no registration/signup screen.** A centered card (logo mark, "Вход" heading, Логин + Пароль fields, primary "Войти" button, inline error state for empty fields) gates the whole app — shown whenever the user isn't authenticated.
- The prototype accepts **any non-empty username/password** (no real credential check — there's no backend yet). Real implementation needs actual auth (session/JWT, password hashing, a users table) — plug real validation in where `submitLogin` is.
- Once logged in, the username shows in the sidebar footer with a "Выйти" (Log out) link that clears the session and returns to the login screen.
- No "forgot password" or "remember me" in this version — ask if those are needed.

## Screens / Views
All screens live in one file/component tree with client-side view switching (a `view` state string, plus an `authed` boolean gating the whole app to the Login screen). A real app should likely make these actual routes, with the login route unauthenticated and everything else behind an auth guard/middleware.

### 0. Login (unauthenticated, full-screen, shown first)
- Centered white card on the app's light background: brand mark + name, "Вход" title + subtitle, error banner (if submitted empty), Логин field, Пароль field (password type), full-width primary "Войти" button.
- On submit with both fields non-empty: authenticates and shows Warehouse. A real backend should verify credentials instead and return a session/token.

### 1. Sidebar navigation (persistent, all screens)
- Fixed-width left rail (220px), full height, surface-colored background, right hairline border.
- Header block: app title "Оптовая база" (Wholesale HQ), bottom border.
- Three nav items, each with an icon (Lucide: `layers`/box for Склад, receipt/ticket for Продажи, `users` for Клиенты) + label: **Склад** (Warehouse), **Продажи** (Sales), **Клиенты** (Clients).
- Active nav item: accent-tinted background (`--color-accent-100`), left border 2px solid accent, text colored `--color-accent-700`.

### 2. Warehouse (list)
- Header row: "Склад" title + two buttons top-right: secondary "Добавить товар" (Add item, opens modal), primary "Добавить приход" (Add income, navigates to Add Income page).
- **Running low strip** ("Заканчивается" — Running low), shown only if any items are low stock: horizontal row of small blueprint cards (190px wide), each with a "МАЛО" (LOW) warning tag, item name, quantity remaining, and minimum threshold label. Sorted lowest-stock-first, capped to a configurable count (default 6, min 3 – max 8).
- **Items table**: columns Товар (Item), Тип (Type, shown as a neutral tag), Количество (Quantity, with unit), Цена / ед. (Price per unit), Общая стоимость (Total value = price × quantity). Rows sorted alphabetically by name; row click → Item Detail.
- "Low stock" rule: item's `quantity <= minQty`.

### 3. Item detail
- Back button to Warehouse.
- Header: item name + LOW STOCK tag if applicable; buttons "Редактировать" (Edit — opens Edit Item modal to set the minimum threshold only) and "Добавить приход" (Add income, pre-filled to this item).
- Type tag below header.
- 4-up stat card grid (blueprint cards): Текущий запас (current stock), Минимальный порог (minimum threshold), Цена / ед. (price/unit), Общая стоимость (total value).
- **Income history table**: Дата (date), Получено (qty received), Цена / ед. (price/unit at that income), Оплачено всего (total paid for that income) — full log, newest first.

### 4. Add income (separate page, not a modal)
- Back button (returns to item detail if opened from an item, else to Warehouse).
- Form (single blueprint card, max-width 460px): Item select, Quantity received + Price per unit (2-col grid), Date. Live-computed total (qty × price) shown above the submit button. Submit disabled until item + qty>0 + price≥0 are valid.
- On submit: increases that item's `quantity` by qty, updates its `price` to the new price, appends an income record, and navigates to that item's detail page.

### 5. Sales (list)
- Header: "Продажи" + primary button "Новая продажа" (New sale) → New Sale page.
- Table columns: Клиент (client name), Телефон (phone), Дата (date), Товары (item count), Сумма (total). **No paid/loan/remaining columns here** — those only live on the Clients pages.
- Row click → Sale Detail. Sorted newest-first.

### 6. Sale detail (view-only, no edit/delete)
- Back to Sales.
- Header: "Продажа — {client name}", subheader with date + phone.
- Line-items table: Товар, Количество, Цена / ед., Сумма (line total).
- 3-up summary cards: Сумма (total), Оплачено при продаже (paid at time of sale), Добавлено в долг (amount added to that client's loan) — the loan figure styled in the danger color.

### 7. New sale (multi-item form)
- Back to Sales.
- Client picker (select) + "+ Новый клиент" secondary button that opens the Add Client modal (and auto-selects the newly created client for this sale).
- Repeatable line-item rows: item select (auto-fills price from the item's current price when picked, editable), quantity, price, computed line total, remove-row icon button (disabled when only one row remains). "+ Добавить строку" (Add row) button below.
- Summary card: Итоговая сумма (grand total, sum of line totals), "Оплачено сейчас" (amount paid now, input), computed "Остаток (в долг)" (remainder added to loan). Submit button "Оформить продажу" disabled until a client is picked and at least one valid item row exists.
- On submit: creates the sale (recording items, date, and paid-at-sale amount), decrements warehouse quantities for each sold item, and opens the new Sale Detail page.

### 8. Clients (list)
- Header: "Клиенты" + primary "Добавить клиента" (Add client) → modal.
- Table columns: Имя (name), Телефон (phone), **Долг** (Loan, danger-colored), **Оплачено** (Paid, success-colored).
- Row click → Client Detail.

### 9. Client detail
- Back to Clients.
- Header: client name + primary button "Внести оплату" (Record payment) → Record Payment page. Phone number below.
- 2-up stat cards: Долг (loan, danger-colored), Оплачено (paid, success-colored).
- **Sales history** table (separate list): Дата, Товары, Сумма, Оплачено, Остаток — clicking a row opens that Sale Detail.
- **Payment history** table (separate list, standalone payments not tied to a specific sale): Дата, Сумма оплаты.

### 10. Record payment (separate page)
- Back to Client Detail.
- Form: Amount paid, Date. Submit "Сохранить оплату" appends a standalone payment record for that client and returns to Client Detail.

### Modals (dialog-backdrop + dialog)
- **Add item**: name (text), type (select + "+" button opening Add Type modal inline), unit (select: кг/л/мл/шт). Does not set price/quantity/min — those start at 0 and are set via Add Income / Edit Item.
- **Add item type**: single "Type name" field, appended to the type list and auto-selected in the Add Item form.
- **Add client**: name, phone number.
- **Edit item**: single field, "Минимальный порог" (minimum threshold) — the only editable field here, used to control the low-stock alert.

## Business Logic / Calculations
- **Item total value** = `price_per_unit * quantity`.
- **Low stock** = `item.quantity <= item.minQty`. The warehouse page shows the N lowest-stock qualifying items (configurable count).
- **Sale total** = sum of `qty * price` across its line items.
- **Sale "added to loan"** = `sale total - amount paid at sale time` (can be 0 if fully paid).
- **Client loan** = (sum of totals of all their sales) − (sum of paid-at-sale amounts across their sales + sum of all standalone payments). Floored at 0 for display.
- **Client paid** = sum of paid-at-sale amounts + sum of standalone payments.
- Selling an item decrements warehouse `quantity`; logging income increases it and updates the item's current price.

## Design Tokens
Pull actual values from `_ds/industry-*/styles.css`; summary:
- **Colors**: light ground `--color-bg` (#f2f2f3), text `--color-text` (#1d1f20), single steel-blue accent `--color-accent` (#5980a6) with 100–900 tonal ramps for accent/neutral/success/danger/warn. Loan figures use danger ramp (`--color-danger-800`), paid figures use success ramp (`--color-success-800`), low-stock tags use warn ramp.
- **Typography**: `--font-heading` = Barlow Condensed (headings, stat numbers), `--font-body` = Barlow (body/table text).
- **Shape**: square corners everywhere; cards/figures use the `.blueprint` treatment (hairline border + 4 corner "+" registration marks via `<i class="corner tl/tr/bl/br">`), never rounded or filled except the primary button.
- **Components used**: `.btn` (`.btn-primary/.btn-secondary/.btn-ghost/.btn-icon/.btn-block`), `.tag` (`.tag-neutral`, plus inline warn/danger/success tints), `.table`, `.field` + `.input`, `.dialog-backdrop` + `.dialog`, `.blueprint` + corner marks, `.card-kicker`.

## Assets
- Icons: inline SVG, Lucide icon set, stroke-width 1.5–2 (no icon image files).
- No photographs used in this design.

## State Management (for reimplementation)
Suggested entities/tables: `items` (name, typeId, unit, quantity, minQty, price), `itemTypes` (name), `incomes` (itemId, qty, price, date), `clients` (name, phone), `sales` (clientId, date, paidAtSale, line items: itemId/qty/price), `payments` (clientId, amount, date). All derived figures (loan, paid, totals, low-stock) should be computed from these rather than stored redundantly, to avoid drift — mirror the calculation rules above.

## Files
- `Wholesale Manager.dc.html` — the full interactive prototype (all screens, mock data, logic).
- `_ds/industry-*/` — the Industry design system: `styles.css` (tokens + component classes), `readme.md` (usage guide), component/foundation reference pages.
