# milliy-guruch-api

Express + TypeScript backend API with PostgreSQL.

## Requirements

- Node.js 24+ (developed on Node 26)
- PostgreSQL 13+

### No build step

Node runs the TypeScript directly via native type stripping, so `src/server.ts`
is the real entry point — there is no `dist/`, no bundler and no watch-compile.
`tsc` is only ever used as a checker:

```bash
npm run typecheck    # tsc --noEmit
```

The tradeoff is that only *erasable* TypeScript is allowed: no `enum`, no
parameter properties, no runtime `namespace`. `erasableSyntaxOnly` in
`tsconfig.json` turns those into compile errors rather than runtime surprises.

## Setup

```bash
npm install
cp .env.example .env   # then edit credentials, and set SESSION_SECRET
```

Create the databases:

```bash
createdb milliy_guruch
createdb milliy_guruch_test   # for the integration tests
```

Run migrations:

```bash
npm run db:migrate
```

Create the first administrator:

```bash
npm run create-admin
```

## Running

```bash
npm run dev        # auto-restart on file changes (node --watch)
npm start          # production
npm test           # integration tests (needs milliy_guruch_test)
npm run typecheck  # type check without emitting
```

Server starts on `http://localhost:3000`.

## Database schema

The wholesale schema (products, warehouses, an append-only stock ledger,
receipts, orders, shipments, transfers, returns, write-offs, pricing) lives in
`migrations/`, applied in filename order by `npm run db:migrate`.

- `docs/api.md` — **full API reference**, with every request and response body
  captured from a live server rather than transcribed from the handlers.
- `docs/schema.md` — table reference and the reasoning behind non-obvious
  modelling decisions.
- `docs/examples.sql` — worked queries, including how a shipment must lock rows
  so overselling is impossible.

## Authentication

Session-based, not JWT. Sessions are rows in Postgres (`session` table, via
`express-session` + `connect-pg-simple`).

The reason is revocation. A signed token stays valid until it expires no matter
what the database says; a session row can be deleted. Here a `root_admin` can
deactivate somebody and their access stops **on their very next request** —
`requireAuth` re-reads the user row every time rather than trusting a copy of
the role baked into a token.

| Aspect | Choice |
| --- | --- |
| Password hashing | argon2id, 19 MiB / t=2 / p=1, minimum 12 characters |
| Session cookie | `mg.sid`, `httpOnly`, `sameSite=lax`, `secure` in production |
| Expiry | Rolling, 12-hour idle timeout (each request extends it) |
| Session contents | The user id and nothing else |
| Login throttle | 5 failures per 15 min per (IP, email) |
| Registration | None. Users are created by a `root_admin`, or by the CLI |

### Authentication is the default

`authGate` is mounted on `/api` **before** the router it protects
(`src/app.ts`), so every request under `/api` passes through it before routing
has even chosen a handler.

```ts
app.use('/api', authGate, routes);
```

A route added anywhere under `/api` — any file, now or in a year — is
authenticated with no action from whoever added it. Making one public requires
adding a line to `PUBLIC_ROUTES` in `src/middleware/auth.ts`, an exact-match
list with no wildcards:

```ts
export const PUBLIC_ROUTES: ReadonlySet<string> = new Set([
  'POST /api/auth/login',
  'GET /api/health',
]);
```

The alternative — a `router.use(requireAuth)` per router — fails open: the day
somebody adds `routes/reports.ts` and forgets the line, the endpoint is public
and nothing reports it. This arrangement fails closed instead.

`tests/authWiring.test.ts` keeps it honest by walking the *live* route table and
asserting that every registered route not named in `PUBLIC_ROUTES` answers 401
without a session, that no route is mounted outside the gate, and that every
`PUBLIC_ROUTES` entry matches a real route.

### Roles

Two, from the `user_role` enum: `root_admin` and `accountant`. `requireRole`
returns 403 (not 401) for an authenticated user with the wrong role — they are
who they say they are, they simply may not do this.

### Login failures are uniform

Unknown email, wrong password and deactivated account all return exactly

```json
{ "error": "Invalid email or password", "code": "invalid_credentials" }
```

with status 401, and all three perform exactly one argon2 verification — the
"no such user" path verifies against a dummy hash so it cannot be distinguished
by timing. Anything else would let an attacker enumerate which addresses have
accounts without ever guessing a password.

### Users are deactivated, never deleted

Every document's `created_by` references `users(id)` under `ON DELETE RESTRICT`,
so a hard delete would either fail or destroy an audit trail. `PATCH` sets
`is_active = false`; there is no `DELETE` endpoint. Deactivated users are hidden
from `GET /api/users` unless `?include_inactive=true`.

A `root_admin` cannot deactivate or demote *themselves*, which guarantees at
least one administrator always remains.

## API

| Method | Path | Auth | Description |
| ------ | ---- | ---- | ----------- |
| GET | `/` | — | Service info |
| GET | `/api/health` | public | Health + DB check |
| POST | `/api/auth/login` | public | Log in, sets session cookie |
| POST | `/api/auth/logout` | session | Destroys the session |
| GET | `/api/auth/me` | session | Current user |
| GET | `/api/users` | root_admin | List users (`?include_inactive=true`) |
| POST | `/api/users` | root_admin | Create a user |
| GET | `/api/users/:id` | root_admin | Get a user |
| PATCH | `/api/users/:id` | root_admin | Change role, deactivate |
| POST | `/api/users/:id/password` | session | Own change, or root_admin reset |

`POST /api/users/:id/password` is the one route not restricted to `root_admin`:
any user may change their own password, and doing so requires
`current_password`. A `root_admin` resetting someone else's does not supply it.
Which rule applies is decided from actor-vs-target in the service, never from
which fields the request body happens to contain.

Example:

```bash
# Log in, keeping the session cookie in a jar
curl -c jar.txt -X POST http://localhost:3000/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"boss@example.com","password":"a-properly-long-password"}'

# Use it
curl -b jar.txt http://localhost:3000/api/auth/me

curl -b jar.txt -X POST http://localhost:3000/api/users \
  -H 'Content-Type: application/json' \
  -d '{"email":"clerk@example.com","full_name":"Clerk","password":"clerk-password-long","role":"accountant"}'
```

## Stock movements

`src/services/stockService.ts` is **the only file permitted to reference
`stock_movements`, `stock_balances` or `stock_reservations`.** Every inventory
change in the system goes through it. Grep for those table names: a hit
anywhere else in `src/` is a bug.

Every function takes a transaction the caller already opened — posting a
document usually means writing the document, its lines and its movements as one
unit, so the service never owns the transaction boundary.

```ts
await withTransaction(async (tx) => {
  const receiptId = await createGoodsReceipt(tx, ...);
  await recordReceipt(tx, {
    items: [{ productId, quantity: '25.5' }],
    warehouseId,
    userId,
    ref: { type: 'goods_receipt', id: receiptId },
  });
});
```

| Function | Effect |
| --- | --- |
| `recordReceipt` | `+` goods in from a supplier |
| `recordShipment` | `-` goods out to a customer; optional `orderId` consumes that order's reservation |
| `recordTransfer` | `-` at source and `+` at destination, atomically |
| `recordWriteoff` | `-` damage, theft, expiry |
| `recordReturn` | `+` or `-`, whichever `returns.direction` says |
| `reserve` | Promises stock to a confirmed order — no ledger row |
| `releaseReservation` | Gives it back |
| `getAvailable` | `quantity - reserved` |

### Balances are written by the database, not by this service

The service inserts into `stock_movements` and `stock_reservations` only. It
never writes `stock_balances` — migration `0005` installs an AFTER INSERT
trigger that folds each ledger row into the rollup, and `0007` does the same for
reservations. Both are `SECURITY DEFINER` so the application role can have write
access to `stock_balances` revoked outright, making "insert a movement" the only
way a balance can change.

That makes "movements and balances move together, or neither does" true one
level below the application: same statement, no window, nothing for a future
contributor to forget. The service *asserts* the trigger fired
(`assertRollupApplied`), so if anyone disables it, every write fails loudly
rather than silently letting the ledger and the rollup drift apart.

### Documents must exist first

`stock_movements_validate_ref` (`0011`) requires `(ref_type, ref_id)` to name a
real document whose warehouse matches the movement. So the caller creates the
`goods_receipt` / `shipment` / `write_off` / `return` / `warehouse_transfer`
first, then records movements against it.

### Concurrency

Outbound operations lock the affected `stock_balances` rows with
`SELECT … FOR UPDATE` **before** reading availability — reading first and
locking after is exactly how two transactions both sell the last unit. Locks are
taken sorted by `(product_id, warehouse_id)`, numerically rather than
lexicographically, so overlapping transactions queue in the same order and
cannot form a deadlock cycle. Transfers lock both warehouses in that one sorted
pass, since the inbound leg's trigger takes the destination lock regardless.

Availability is `quantity - reserved_quantity`, so a shipment cannot spend stock
promised to a different order. A shipment given its own `orderId` consumes that
reservation *before* availability is measured — otherwise an order that reserved
the last unit would be unable to ship it.

### Quantities are decimal, end to end

`numeric(18,4)`. node-postgres returns numeric as an exact decimal **string**,
and quantities stay strings from the driver to the database and back. All
arithmetic happens in SQL; `decimal.js` is used only to validate input and to
compare a request against availability. No quantity is ever a JS number, and
input with more than four decimal places is rejected rather than silently
quantized.

### Errors

Typed classes in `src/services/stockErrors.ts`, deliberately *not* HTTP errors —
this service has no HTTP layer and is also called from CLI and import paths.
`InsufficientStockError` carries `productId`, `warehouseId`, `requested` and
`available`; there are also `UnknownProductError`, `UnknownWarehouseError`,
`InvalidQuantityError`, `DuplicateProductError` and
`InvalidDocumentReferenceError`. Duplicate `productId`s in one `items` array are
rejected, never summed.

## Bootstrap

The first `root_admin` is created by a CLI script, never over HTTP:

```bash
npm run create-admin
```

A bootstrap *endpoint* would have to be reachable without authentication (there
is nobody to authenticate as yet), leaving a permanently guarded route that is
one bad migration away from letting an anonymous caller mint an administrator.
Requiring shell and database access is a far better gate and costs nothing —
this runs once per deployment.

Non-interactive, for provisioning:

```bash
ADMIN_EMAIL=boss@example.com ADMIN_NAME='Boss' ADMIN_PASSWORD='...' npm run create-admin
```

The password goes through the environment rather than an argv flag so it does
not appear in the process list.

## Deployment notes

- **`SESSION_SECRET` is required in production** and must be ≥32 characters; the
  server refuses to start otherwise. Changing it logs every user out.
- **Set `TRUST_PROXY=true` when running behind a reverse proxy.** Without it,
  `secure` cookies are never sent and the login rate limiter keys every request
  to the proxy's address, so five bad passwords lock out the whole company.
  Setting it *without* a proxy is the mirror-image bug: clients can spoof
  `X-Forwarded-For` and defeat the throttle.
- **The login rate limiter is in-memory.** Counters reset on restart and are not
  shared between instances, so N processes multiply the effective limit by N.
  Moving it to a Postgres-backed store is the natural upgrade for a
  multi-instance deployment.
- **Set `CORS_ORIGINS`** if a browser frontend is ever added; cookie sessions
  need an explicit origin allowlist, since `Access-Control-Allow-Origin: *`
  cannot be combined with credentials.

## Project structure

```
migrations/              # Numbered .sql migrations (source of truth for schema)
docs/                    # Schema reference + example queries
scripts/
└── create-admin.ts      # Bootstrap CLI for the first root_admin
src/
├── app.ts               # Express app: middleware + route wiring + the auth gate
├── server.ts            # HTTP server bootstrap + graceful shutdown
├── session.ts           # Session store, cookie policy, revocation helpers
├── errors.ts            # HttpError + status helpers
├── config/
│   └── env.ts           # Environment config, fail-fast validation
├── db/
│   ├── pool.ts          # PostgreSQL pool, query + transaction helpers
│   └── migrate.ts       # Migration runner (applies migrations/*.sql once each)
├── domain/
│   └── user.ts          # User shapes; keeps password hashes out of responses
├── middleware/
│   ├── auth.ts          # requireAuth, requireRole, authGate, PUBLIC_ROUTES
│   ├── validate.ts      # zod validation at the route boundary
│   ├── rateLimit.ts     # Login throttle
│   ├── asyncHandler.ts  # Express 4 async error propagation
│   └── errorHandler.ts  # 404 + centralized error handling
├── schemas/             # zod request schemas
├── services/            # authService, userService, passwords (argon2)
├── controllers/         # Request handlers
├── routes/              # Route tables
└── types/express.d.ts   # Session + req.user type augmentation
tests/
├── auth.test.ts         # Login, sessions, revocation
├── users.test.ts        # Role enforcement, user management, passwords
├── rateLimit.test.ts    # Login throttling
├── authWiring.test.ts   # "Authenticated by default" invariants
└── helpers.ts           # Test app, database reset, fixtures
```
