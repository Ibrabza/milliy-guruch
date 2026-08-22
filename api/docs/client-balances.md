# Client balances & предоплата — frontend guide

> Start with **[README.md](./README.md)** for the shared conventions.

A client who has paid more than they have bought is **in credit**, not in
negative debt. This page is about representing that.

---

## The rule

```
net = (openingTradeTotal + Σ sales) − (openingPaid + Σ payments)

net > 0  →  debt = net,   prepayment = 0
net < 0  →  debt = 0,     prepayment = −net
net = 0  →  both zero
```

**`debt` and `prepayment` are never both non-zero.** There is no negative debt,
and the excess is never floored away.

Three ways to report an overpayment, two of them wrong:

| | Result |
| --- | --- |
| Negative debt — `Долг: −500 000` | A sentence nobody says. Reads as a bug |
| Floored at zero | The client's 500 000 vanishes from every screen |
| **Two fields** | What a person would actually write down |

---

## Where you already are

`shared/lib/calc.ts` handles the opening balances correctly — `ClientOpening`
is threaded through `allocateClientPayments`, and `ClientsStore.ledgerFor`
passes it. That part is done.

What is missing is only the floor:

```ts
// calc.ts, in allocateClientPayments
return { balance: { totalSold, paid, loan: Math.max(totalSold - paid, 0) }, perSale };
//                                            ^^^^^^^^ an overpayment lands here and is lost
```

---

## Two ways to fix it. Pick one.

### Option A — keep it local (smallest change)

Add the field beside `loan`:

```ts
export interface ClientBalance {
  totalSold: number;
  paid: number;
  /** What is still owed. Floored at zero — an overpayment is `prepayment`. */
  loan: number;
  /** Paid in advance. Never non-zero at the same time as `loan`. */
  prepayment: number;
}
```

```ts
return {
  balance: {
    totalSold,
    paid,
    loan: Math.max(totalSold - paid, 0),
    prepayment: Math.max(paid - totalSold, 0),
  },
  perSale,
};
```

Two lines, no new request, and the per-sale allocation stays coherent with the
aggregate. **This is the pragmatic choice**, and there is one call site to check
(`ClientsStore.ledgerFor`).

One caveat: round before comparing if you ever see a phantom prepayment of `0`.
`numeric(18,2)` arithmetic can land a hair below zero for a client who is
exactly square — the server does `Math.round` on the net figure for this reason.

### Option B — use the server

```
GET /api/wholesale/clients/balances
```

Does the whole calculation in SQL, opening figures included, already split.
The counterpart of `GET /api/wholesale/suppliers`.

```json
{
  "clients": [
    { "id": "1", "name": "Должник", "phone": "+998901111111",
      "openingTradeTotal": 0, "openingPaid": 0,
      "totalTrade": 100000, "totalPaid": 40000,
      "debt": 60000, "prepayment": 0 },
    { "id": "2", "name": "Предоплатил", "phone": "+998902222222",
      "openingTradeTotal": 0, "openingPaid": 0,
      "totalTrade": 100000, "totalPaid": 400000,
      "debt": 0, "prepayment": 300000 }
  ],
  "totals": { "totalTrade": 200000, "totalPaid": 440000,
              "debt": 60000, "prepayment": 300000 }
}
```

```ts
export interface ClientBalanceRow {
  id: Id;
  name: string;
  phone: string;
  openingTradeTotal: number;
  openingPaid: number;
  /** Billed ever: opening + every sale here. */
  totalTrade: number;
  /** Paid ever: opening + every payment here. */
  totalPaid: number;
  /** Never negative. */
  debt: number;
  /** Never negative, never non-zero at the same time as `debt`. */
  prepayment: number;
}

export interface ClientBalances {
  clients: ClientBalanceRow[];
  totals: { totalTrade: number; totalPaid: number; debt: number; prepayment: number };
}

async loadClientBalances(): Promise<ClientBalances> {
  const response = await http.get<ClientBalances>('/wholesale/clients/balances');
  return response.data;
}
```

Open to anyone signed in. Retired clients are excluded; a client with no history
comes back with zeros rather than being omitted.

**Worth it if** you want one implementation of the arithmetic — this endpoint is
what the Telegram notification and any future statement use, so a client screen
built on it can never disagree with a message the customer received.

### Either way, `calc.ts` keeps the per-sale allocation

`allocateClientPayments` answers a different question — *which* sales a client's
payments settled, oldest first — and the detail screen needs it. The endpoint
only gives aggregates. Do not try to replace it.

---

## Rendering

Show them as two different things, never one signed number:

```tsx
{row.prepayment > 0 ? (
  <span className={styles.credit}>Предоплата {format(row.prepayment)} сум</span>
) : (
  <span className={styles.debt}>Долг {format(row.debt)} сум</span>
)}
```

A prepaid client should not read as "Долг 0" — that is true and unhelpful, and
hides money the business is holding.

## The totals do not net off

`totals.debt` sums the debts; `totals.prepayment` sums the credits. **One
client's credit does not reduce another's debt.**

```
Должник       долг 60 000
Предоплатил   предоплата 300 000
ИТОГО         долг 60 000 · предоплата 300 000     ← not "−240 000"
```

Netting them would understate what is actually out there to collect, which is
the one figure the clients page exists to show. If you compute totals yourself
from Option A, sum the two columns separately.

## Where else this shows up

The **Telegram sale notification** already handles it — a prepaid client's
message now ends with

```
Предоплата клиента: 300 000 сум
```

instead of the negative debt it used to print. Nothing to do on your side;
mentioned so the app and the group chat are known to agree.

## Traps

1. **Never render a negative balance.** If you see one, something is summing
   `debt − prepayment`.
2. **Don't sum the two into one figure** for a totals row.
3. **A prepaid client still has sales history.** `totalTrade` is what they
   bought; `prepayment` is only the excess of payments over it.
4. **Option A and Option B must not both be live** on the same screen showing
   different numbers. Pick one per screen.
