# Telegram sale notifications

When a sale is recorded, the server posts a summary to a Telegram group: who
bought, what they took, what it came to, what they paid, and what is still owed.

```
🧾 Новая продажа

Клиент: Джавлон Ака
Дата: 2026-08-10

• Яблоки — 10 кг × 9 000 = 90 000
• Рис Лазер — 25 кг × 12 000 = 300 000
• Мешки — 100 шт × 1 500 = 150 000

Сумма: 540 000 сум
Оплачено: 200 000 сум
Долг по продаже: 340 000 сум
Общий долг клиента: 640 000 сум
```

Nothing on the frontend changes. This is entirely server-side, fired by
`POST /api/wholesale/sales`.

---

## Setup

Two environment variables. **Both blank turns the feature off** — the server
does not notify, does not warn, and nothing else changes. That is the normal
state in development and in the test suite.

### 1. `TELEGRAM_BOT_TOKEN`

From [@BotFather](https://t.me/BotFather). The bot for this project is
`@milliy_guruch_bot`.

> **This is a bearer credential for the entire bot.** Anyone holding it can post
> as the bot and read everything it can see. Treat it exactly like
> `SESSION_SECRET`: it belongs in `.env`, which is gitignored, and never in a
> commit, a screenshot, or a chat message. If it leaks, `/revoke` in @BotFather
> issues a new one and invalidates the old immediately.

### 2. `TELEGRAM_CHAT_ID`

The group to post into. **This is the step that cannot be done from the code.**

1. Add `@milliy_guruch_bot` to the group.
2. Send any message in that group.
3. Read the id back:

```bash
curl -s "https://api.telegram.org/bot<TOKEN>/getUpdates" \
  | grep -o '"chat":{"id":[-0-9]*'
```

Group and supergroup ids are **negative** — `-1001234567890`. If you get a
positive number you are looking at a private chat with yourself, not the group.

If `getUpdates` comes back empty, the bot is not in the group yet, or nobody has
posted since it joined. Telegram only retains updates for 24 hours.

### 3. Put them where they belong

**Locally** — `api/.env`:

```
TELEGRAM_BOT_TOKEN=8975...
TELEGRAM_CHAT_ID=-1001234567890
```

**In production** — the *root* `.env`, the one docker-compose interpolates.
`docker-compose.yml` already passes both through to the api container. Then:

```bash
docker compose up -d api
```

No migration, no rebuild of anything else.

### 4. Confirm it works

```bash
curl -s "https://api.telegram.org/bot<TOKEN>/getMe"        # is the token live?
curl -s -X POST "https://api.telegram.org/bot<TOKEN>/sendMessage" \
  -d "chat_id=<CHAT_ID>" -d "text=test"                     # can it reach the group?
```

Then record a real sale and watch the group.

---

## What it guarantees

**A notification failure never fails a sale.** This is the design constraint the
whole implementation is shaped around, and it is worth being explicit about.

By the time anything Telegram-related runs, the sale is committed: stock has
moved, the ledger has a row, the customer has the goods. If Telegram is down, if
the token was revoked, if the bot was kicked from the group — the only correct
behaviour is to log it and carry on. Rolling a sale back because a chat message
did not send would be an outage caused entirely by the notifier.

So:

- the message is sent **after** the transaction commits, never inside it;
- the transport catches everything — network errors, non-2xx responses, timeouts;
- there is a **5-second deadline**, so a hung connection cannot hold the sale's
  HTTP response open behind it;
- a sale that *fails* (oversell, unknown client) sends nothing, because the
  group must never be told about goods that never left the building.

There are tests for each of those. `tests/telegram.test.ts` breaks the transport
four different ways and asserts the sale survived intact every time.

**What it does not do:** retry. A failed message is logged and gone. Adding a
queue would mean persistence, redelivery and ordering, which is a lot of machine
ry for a convenience notification — if the group misses one, the sale is still
in the app. Say the word if that trade should go the other way.

---

## The message

Built by `formatSaleMessage` in `src/domain/saleNotification.ts` — a pure
function with no I/O, which is why it can be tested exhaustively.

| Line | Source |
| --- | --- |
| Клиент | `customers.name`, read in the same transaction as the sale |
| Дата | the sale's `date`, as entered |
| Each `•` line | item name, unit, qty × price = line total |
| Сумма | sum of the lines |
| Оплачено | `paidAtSale` — handed over at the till |
| Долг по продаже | Сумма − Оплачено |
| Общий долг клиента | every non-cancelled order total − every payment |

Two details worth knowing:

**Общий долг клиента is computed in SQL, not taken from the frontend.** The
browser derives the same figure in `shared/lib/calc.ts` for the screens, but a
number in a group chat is read by people who are not looking at the app and
cannot check it, so it is computed server-side from the ledger. If that query
fails the line is **omitted** rather than shown as `0` — "owes nothing" is a
claim somebody might act on, and it must never be something the message says by
accident.

**Parse mode is HTML, not MarkdownV2.** MarkdownV2 requires escaping eighteen
characters including `.`, `-` and `!`, all of which occur naturally in product
names; one missed escape is a 400 and a message nobody receives. HTML needs
three (`&`, `<`, `>`), which is a rule that can be got right — and is, including
for a client named `<b>Злоумышленник</b>`.

---

## Changing it

| To change | Edit |
| --- | --- |
| Wording, ordering, what is included | `formatSaleMessage`, `src/domain/saleNotification.ts` |
| Which events notify | `notifySaleCreated` call in `src/services/wholesaleService.ts` |
| Timeout, parse mode, retries | `src/services/telegram.ts` |

The formatter is pure, so any change to the wording is verified by editing one
expected string in `tests/telegram.test.ts` — no network, no database.

Deliveries, payments and expenses deliberately do **not** notify. Adding one is
a call to `sendMessage` with a second formatter; the transport is already
shared. It was left out because a group that gets a message for every event
stops being read.
