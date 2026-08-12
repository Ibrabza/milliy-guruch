# API reference

Every response body below was captured from a live server, not transcribed from
the handlers. Base URL in development is `http://localhost:3000`.

- [Conventions](#conventions)
- [Errors](#errors)
- [Service](#service)
- [Authentication](#authentication)
- [Users](#users)
- [Settings](#settings)
- [Warehouses](#warehouses)
- [Stock](#stock-no-http-layer)

The wholesale counter's own endpoints — items, deliveries, clients, sales,
suppliers, payments, and the edit/delete operations on all of them — are
documented separately in [wholesale-api.md](./wholesale-api.md).

Staff and company expenses are in
[staff-expenses-api.md](./staff-expenses-api.md).

---

## Conventions

**Authentication is session-based, not bearer tokens.** `POST /api/auth/login`
sets an `mg.sid` cookie; send it on every subsequent request. With `curl`, use a
cookie jar (`-c` to save, `-b` to send). Browsers need `credentials: 'include'`
and an entry in `CORS_ORIGINS`.

**Every route under `/api` requires a session** unless listed as *public*. There
are exactly two public routes: `POST /api/auth/login` and `GET /api/health`. A
request to any other path — including one that does not exist — returns `401`
rather than `404`, so probing cannot reveal which endpoints are real.

**Ids are strings, not numbers.** Every id column is `bigint`, and the driver
returns bigint as text rather than risk precision loss above 2^53. So
`"id": "3"`, never `"id": 3`.

**Timestamps are ISO 8601 UTC.** `created_at` and `updated_at` are on every
resource; `updated_at` is maintained by a database trigger.

**Password hashes are never returned by any endpoint, in any shape.**

**Request bodies are `application/json`** and validated at the route boundary.
Unknown fields are stripped rather than rejected, so a client cannot smuggle
`role` or `is_active` into a payload that has no business carrying them.

### Roles and the root permission

Authorisation has two levels, and they answer different questions.

| Level | Field | Question it answers |
| --- | --- | --- |
| Role | `role` | What job does this person do? |
| Permission | `is_root` | May they change what has already been recorded? |

| Role | Scope |
| --- | --- |
| `root_admin` | Everything, including user management and creating reference data |
| `accountant` | Day-to-day operations; read-only on reference data |

`is_root` — the **root permission** — is what every `PATCH` and `DELETE` on an
existing record requires: editing a sale, deleting a delivery, renaming a
warehouse, retiring a client. It is a narrowing of `root_admin`, never a way
around it: an `accountant` cannot hold it (the database refuses), and a
`root_admin` can have it withheld.

A new `root_admin` gets it by default, so the common case needs no thought. Send
`is_root: false` when creating or patching a user to make an administrator who
maintains users and the catalogue but may not rewrite the books.

**Clients should render against `is_root`, not against `role`.** It arrives on
`GET /api/auth/me` and is re-read from the database on every request, so it is
never stale. A screen that offers a delete button the server will refuse is
worse than one that never offered it.

A wrong role or a missing permission returns `403`, never `401` — the caller is
authenticated, they simply may not do this. Telling a correctly logged-in user to
log in again would be the wrong instruction.

---

## Errors

Every failure, from every route, uses one envelope:

```json
{
  "error": {
    "code": "conflict",
    "message": "A warehouse with that code already exists",
    "field": "code"
  }
}
```

`code` is the stable thing to branch on — messages are written for humans and get
reworded. `field` appears when the error is about exactly one request field.
`details` appears instead when several fields are wrong:

```json
{
  "error": {
    "code": "bad_request",
    "message": "Validation failed",
    "details": [
      { "field": "password", "message": "Password must be at least 12 characters" }
    ]
  }
}
```

| Status | `code` | Meaning |
| --- | --- | --- |
| 400 | `bad_request` | Validation failed; see `field` or `details` |
| 401 | `unauthorized` | No session, or the session is no longer valid |
| 401 | `invalid_credentials` | Login failed (see the note below) |
| 403 | `forbidden` | Authenticated, but not permitted |
| 404 | `not_found` | No such resource |
| 409 | `conflict` | Unique constraint — `field` names the column |
| 409 | `referenced` | Delete refused: documents reference this row |
| 429 | `rate_limited` | Too many failed logins |
| 500 | `internal_error` | Bug. Details are logged, never returned in production |

`conflict` and `referenced` are deliberately distinct: the first is fixed by
choosing another value, the second by not deleting at all.

---

## Service

### `GET /` — public

```json
{ "name": "milliy-guruch-api", "status": "running" }
```

### `GET /api/health` — public

Also verifies the database connection. Returns `503` with
`{"status":"degraded","db":"disconnected"}` if the database is unreachable.

```json
{ "status": "ok", "db": "connected" }
```

---

## Authentication

### `POST /api/auth/login` — public

```json
{ "email": "boss@example.com", "password": "a-properly-long-password" }
```

`200` — sets the `mg.sid` cookie (`HttpOnly`, `SameSite=Lax`, `Secure` in
production, 12-hour rolling idle expiry).

```json
{
  "user": {
    "id": "2",
    "email": "boss@example.com",
    "full_name": "Boss",
    "role": "root_admin",
    "is_root": true,
    "is_active": true,
    "last_login_at": null,
    "created_at": "2026-08-02T09:59:14.375Z",
    "updated_at": "2026-08-02T09:59:14.375Z"
  }
}
```

The email is trimmed and lowercased, so `  BOSS@Example.COM ` works.
`last_login_at` reflects the *previous* login; the current one is visible on the
next request.

**Failures are deliberately uniform.** Unknown email, wrong password, and
deactivated account all return the identical `401`, and all three perform the
same amount of cryptographic work so they cannot be told apart by timing either:

```json
{ "error": { "code": "invalid_credentials", "message": "Invalid email or password" } }
```

Anything else would let someone enumerate which addresses have accounts without
ever guessing a password.

| Status | When |
| --- | --- |
| 400 | Malformed email, or empty password |
| 401 | Any authentication failure |
| 429 | More than 5 failures in 15 min for this (IP, email) pair |

The rate limit counts **failures only** — logging in correctly on the sixth
attempt is fine. Once tripped, even the correct password is refused until the
window expires.

### `POST /api/auth/logout` — session required

No body. Returns `204` and clears the cookie. Requires a session: `401` without
one.

### `GET /api/auth/me` — session required

```json
{ "user": { "id": "2", "email": "boss@example.com", "full_name": "Boss",
            "role": "root_admin", "is_root": true, "is_active": true,
            "last_login_at": "2026-08-02T09:59:28.826Z",
            "created_at": "…", "updated_at": "…" } }
```

The user row is re-read from the database on **every** authenticated request, so
this always reflects the current role, permission and active status — never a
stale copy from login time.

`is_root` is the field a client gates its edit and delete affordances on. See
[Roles and the root permission](#roles-and-the-root-permission).

---

## Users

There is no public registration. Accounts are created by a `root_admin`, or by
`npm run create-user` on the server — see below.

### `GET /api/users` — root_admin

Query: `include_inactive=true` to include deactivated accounts (default
`false`).

```json
{ "users": [ { "id": "1", "email": "akmal@777.com", "full_name": "Akmal Rakhimov",
               "role": "root_admin", "is_root": true, "is_active": true,
               "last_login_at": null,
               "created_at": "…", "updated_at": "…" } ] }
```

> Not paginated, unlike `/api/warehouses`. See [Known inconsistencies](#known-inconsistencies).

### `POST /api/users` — **removed**

Accounts cannot be created over the API. The endpoint answers `403` with a
message naming the command instead:

```json
{ "error": { "code": "forbidden",
             "message": "Accounts cannot be created over the API. Run `npm run create-user` on the server…" } }
```

**Why.** Minting an account is the one operation that creates a *new* way in. An
endpoint for it means a stolen `root_admin` session can leave a permanent back
door behind — one that survives the password change, the session purge and the
audit that follows. Everything else that session can do is visible in the data
and reversible; a new account is neither, because nobody knows to look for it.

Accounts are created on the server:

```bash
docker compose exec -it api npm run create-user
```

It prompts for full name, email, password (hidden, entered twice) and role, and
for a `root_admin` it asks whether they may edit and delete existing records.
Non-interactively:

```bash
docker compose exec \
  -e USER_EMAIL=clerk@example.com \
  -e USER_NAME='Nodira Karimova' \
  -e USER_PASSWORD='at-least-12-chars' \
  -e USER_ROLE=accountant \
  api npm run create-user
```

`USER_IS_ROOT=false` with `USER_ROLE=root_admin` creates an administrator who
manages users and the catalogue but may not rewrite posted records.
`npm run create-admin` still works and still means a full `root_admin`.

> **What this does not cover.** Changing a role, granting `is_root`, deactivating
> an account and resetting a password are all still `PATCH`/`POST` over the API
> for an existing `root_admin`. A stolen session can therefore still promote an
> accountant or reset their password — it just cannot create an account nobody
> is watching. Move those to the CLI too if that gap matters to you.

### `GET /api/users/:id` — root_admin

`200` → `{ "user": { … } }`. `404` if absent, `400` for a non-numeric or
out-of-range id.

### `PATCH /api/users/:id` — root_admin

At least one of:

```json
{ "role": "root_admin", "is_root": false, "is_active": false }
```

`200` → `{ "user": { … } }`. An empty body is `400` — almost always a typo'd
field name, which would otherwise return `200` having changed nothing.

**Every change takes effect immediately.** Deactivating a user, changing their
role, or granting/revoking `is_root` destroys their sessions and their very next
request is rejected. There is no token that stays valid until it expires.

**Demotion carries the permission away with it.** `{ "role": "accountant" }` on
a root user also clears `is_root`, because an accountant cannot hold it. Asking
for both at once (`role: "accountant"` with `is_root: true`) is `400`.

**There is no `DELETE`.** Every document's `created_by` references `users` under
`ON DELETE RESTRICT`, so a hard delete would either fail or destroy an audit
trail. Deactivate instead.

**You cannot demote, deactivate, or un-root yourself** (`403`). Since only a
`root_admin` can edit users and the last one cannot remove themselves, at least
one administrator always survives — and the last root user cannot strand the
installation with nobody able to correct a mis-keyed record.

### `POST /api/users/:id/password` — session required

The one route not restricted to `root_admin`.

Changing **your own** password requires the current one:

```json
{ "current_password": "the-old-one", "new_password": "the-new-one" }
```

A `root_admin` resetting **someone else's** omits it:

```json
{ "new_password": "the-new-one" }
```

Returns `204`. Which rule applies is decided from who is acting on whom — never
from which fields the body happens to contain, or omitting `current_password`
would be enough to skip the check.

| Case | Other sessions |
| --- | --- |
| You change your own | Destroyed; the session you used survives |
| Admin resets another's | All destroyed — the user is logged out everywhere |

| Status | When |
| --- | --- |
| 400 | Missing/incorrect `current_password`, or new password under 12 chars |
| 403 | Non-admin changing someone else's password |
| 404 | No such user |

---

## Settings

Business-wide settings — policy choices, not records of anything that happened.
One row, always present, so neither endpoint has a "not configured yet" case.

| Operation | Who |
| --- | --- |
| `GET /api/settings` | Any signed-in user |
| `PATCH /api/settings` | The **root permission** (`is_root`) |

Reading is open because the settings shape what every screen draws — an
accountant's clients list highlights the same people an administrator's does.
Writing is gated because a setting changes what *everyone* sees, which is the
same class of act as editing a posted record and gets the same gate.

### `GET /api/settings` — session required

```json
{
  "settings": {
    "clientLoanCutline": 750000,
    "updatedAt": "2026-08-10T09:14:22.104Z",
    "updatedBy": "1"
  }
}
```

`updatedBy` is null until somebody changes a setting for the first time.
`updatedAt` never is — it starts as the moment the settings row was created.

**The same object rides along on `GET /api/wholesale`**, as `settings`. The
counter reads it from there: the clients screen cannot draw a row without the
cutline, and a second request for one number would give that screen a second
loading state to get wrong. Both come from one service call, so they cannot
disagree.

### `PATCH /api/settings` — root permission

At least one field. `200` → the full settings object.

```json
{ "clientLoanCutline": 750000 }
```

**`clientLoanCutline`** — the debt above which a client is highlighted and
sorted to the top of the clients list, in сум. The comparison is strict, so the
cutline is the largest debt still considered normal: at exactly this figure a
client is not flagged.

**Zero switches it off**, and is the only way to. It is a real value rather than
a null, so there is one "off" state instead of two that look identical on screen.

| Status | When |
| --- | --- |
| 400 | Empty body, a negative cutline, or one finer than four decimal places |
| 403 | The user lacks the root permission |

A misspelled field name is a `400`, not a silent success: unknown keys are
stripped, leaving an empty patch, which is refused.

---

## Warehouses

Reference data. Any authenticated user may read; only `root_admin` may write.

### `GET /api/warehouses` — session required

Returns a **paginated envelope**:

```json
{
  "data": [
    { "id": "1", "code": "SMK-01", "name": "Smoke Depot",
      "address": "Test Street 1", "is_active": true,
      "created_at": "…", "updated_at": "…" }
  ],
  "meta": { "page": 1, "pageSize": 50, "total": 1, "totalPages": 1 }
}
```

| Query | Default | Notes |
| --- | --- | --- |
| `page` | `1` | |
| `pageSize` | `50` | Above the maximum is a `400`, not silently clamped |
| `search` | — | Case-insensitive, matches `code` and `name` |
| `is_active` | — | `true` / `false` |
| `sort` | `code` | One of `code`, `name`, `is_active`, `created_at`, `updated_at` |
| `order` | `asc` | `asc` / `desc` |

An unknown `sort` is rejected with `400` naming the allowed columns, rather than
being interpolated into SQL.

### `POST /api/warehouses` — root_admin

```json
{ "code": "smk-01", "name": "Smoke Depot", "address": "Test Street 1" }
```

`201` → `{ "warehouse": { … } }`. **`code` is uppercased**, so casing cannot
create a near-duplicate. `address` is optional.

`409` with `field: "code"` on a duplicate. `400` if `name` is missing.

### `GET /api/warehouses/:id` — session required

`200` → `{ "warehouse": { … } }`, `404` if absent.

### `PATCH /api/warehouses/:id` — root permission

Any of `code`, `name`, `address`, `is_active`. An explicit `null` clears a
nullable column; an omitted field is left alone. Empty body is `400`.

### `DELETE /api/warehouses/:id` — root permission

`204` when nothing references it. `409` with `code: "referenced"` when a
document does — deactivate it via `PATCH { "is_active": false }` instead.

---

## Stock (no HTTP layer)

Inventory has **no REST endpoints**. All stock changes go through
`src/services/stockService.ts`, called in-process by whatever posts the document,
inside the caller's transaction. See the README for the full contract.

This is not an oversight. A movement is only valid alongside the document that
caused it — `stock_movements` requires `(ref_type, ref_id)` to name a real
document whose warehouse matches — so "adjust stock" is not a meaningful
standalone HTTP verb. When document endpoints are added, they will call this
service internally rather than exposing the ledger.

| Function | Effect |
| --- | --- |
| `recordReceipt` | `+` goods in from a supplier |
| `recordShipment` | `-` goods out; optional `orderId` consumes that order's reservation |
| `recordTransfer` | `-` at source and `+` at destination, atomically |
| `recordWriteoff` | `-` damage, theft, expiry |
| `recordReturn` | `+` or `-`, per `returns.direction` |
| `reserve` | Promises stock to an order — no ledger row |
| `releaseReservation` | Gives it back |
| `getAvailable` | `quantity - reserved` |

Errors are typed classes (`InsufficientStockError`, `UnknownProductError`,
`InvalidQuantityError`, …), not HTTP errors — whatever eventually exposes these
over HTTP decides that insufficient stock is a `409`.

---

## Known inconsistencies

Recorded rather than hidden, so they get fixed deliberately.

1. **List envelopes differ.** `GET /api/warehouses` returns `{ data, meta }`
   with pagination; `GET /api/users` returns a bare `{ users: [...] }`. The
   warehouse shape is the newer, better one. Users should adopt it, which is a
   breaking change for any client already reading `body.users`.
2. **`GET /api/users` has no `search` or `sort`.** Fine at the current scale —
   an internal tool has tens of users, not thousands — but it will need them
   before it needs anything else on this list.
