import { makeAutoObservable } from 'mobx';

import { allocateClientPayments } from '../shared/lib/calc.ts';
import type { ClientBalance, ClientLedger } from '../shared/lib/calc.ts';
import type {
  Client,
  CreateClientInput,
  Id,
  Payment,
  Sale,
  SalesReport,
  SalesReportRange,
  UpdateClientInput,
  UpdatePaymentInput,
} from '../shared/api/types.ts';
import type { DataStore } from './DataStore.ts';

export interface ClientRow {
  client: Client;
  balance: ClientBalance;
  /** Their debt has passed the cutline. Drawn in red, and sorted to the top. */
  overCutline: boolean;
}

export class ClientsStore {
  private readonly data: DataStore;

  constructor(data: DataStore) {
    this.data = data;
    makeAutoObservable<ClientsStore, 'data'>(this, {
      data: false,
      clientById: false,
      ledgerFor: false,
      balanceFor: false,
      salesFor: false,
      paymentsFor: false,
    });
  }

  get clients(): Client[] {
    return this.data.clients;
  }

  /**
   * Debt at which a client starts being shown in red, in сум. Zero is off.
   *
   * A business-wide setting rather than a per-browser one: the office and the
   * counter chase the same people, so it arrives with the records and changes
   * for everybody at once. The comparison is strict — the cutline is the
   * largest debt still considered normal, so a client is flagged once they are
   * *past* it.
   */
  get loanCutline(): number {
    return this.data.settings.clientLoanCutline;
  }

  /**
   * The clients table: every client with their running loan and paid totals,
   * the ones over the cutline first.
   *
   * Sorting is what makes the cutline more than a colour — the people who owe
   * most past the limit are the ones the day starts with, and they are at the
   * top of the list rather than somewhere down it under D. Below them the order
   * stays alphabetical, which is how you find someone you already have in mind.
   */
  get rows(): ClientRow[] {
    return this.data.clients
      .map((client) => {
        const balance = this.balanceFor(client.id);
        return {
          client,
          balance,
          overCutline: this.loanCutline > 0 && balance.loan > this.loanCutline,
        };
      })
      .sort((a, b) => {
        if (a.overCutline !== b.overCutline) return a.overCutline ? -1 : 1;
        if (a.overCutline) return b.balance.loan - a.balance.loan;
        return a.client.name.localeCompare(b.client.name, 'ru');
      });
  }

  /**
   * The totals across every client — the figures at the top of the page.
   *
   * Summed from each client's own balance rather than from the raw sales and
   * payments, so the header and the column beneath it are the same arithmetic:
   * a client who has overpaid has their loan floored at zero in both, and the
   * total cannot come out lower than the rows that make it up.
   */
  get totals(): ClientBalance {
    return this.rows.reduce(
      (sum, row) => ({
        totalSold: sum.totalSold + row.balance.totalSold,
        paid: sum.paid + row.balance.paid,
        // The two are summed separately and never netted against each other:
        // one client's credit does not reduce another's debt, and subtracting
        // it would understate what is actually out there to collect — the one
        // figure this page exists to show.
        loan: sum.loan + row.balance.loan,
        prepayment: sum.prepayment + row.balance.prepayment,
      }),
      { totalSold: 0, paid: 0, loan: 0, prepayment: 0 },
    );
  }

  /** How many clients are holding a credit. Drives whether the card appears. */
  get prepaidCount(): number {
    return this.rows.filter((row) => row.balance.prepayment > 0).length;
  }

  /** How many clients are past the cutline. Zero when it is switched off. */
  get overCutlineCount(): number {
    return this.rows.filter((row) => row.overCutline).length;
  }

  /**
   * Moves the cutline, for everyone. Root permission; rejects otherwise.
   *
   * Zero, or anything unusable, switches it off — the server takes zero as a
   * real value for exactly that purpose, so there is one "off" state rather
   * than two that look identical on screen.
   */
  setLoanCutline(value: number) {
    return this.data.updateSettings({
      clientLoanCutline: Number.isFinite(value) && value > 0 ? value : 0,
    });
  }

  clientById(id: Id | undefined): Client | undefined {
    return this.data.clientById(id);
  }

  /**
   * The client's whole money picture: the aggregate, plus how their payments
   * have landed across their individual sales.
   *
   * One call rather than a balance function and a separate per-sale one, so the
   * two can never be computed from different inputs and disagree.
   */
  ledgerFor(clientId: Id): ClientLedger {
    const client = this.data.clientById(clientId);
    return allocateClientPayments(
      this.data.salesForClient(clientId),
      this.data.paymentsForClient(clientId),
      // What they traded before the system knew them, if they arrived by
      // import. Without this an imported client reads as owing nothing.
      client && {
        openingTradeTotal: client.openingTradeTotal,
        openingPaid: client.openingPaid,
      },
    );
  }

  balanceFor(clientId: Id): ClientBalance {
    return this.ledgerFor(clientId).balance;
  }

  /** That client's sales, newest first. */
  salesFor(clientId: Id): Sale[] {
    return this.data.salesForClient(clientId).sort((a, b) => b.date.localeCompare(a.date));
  }

  /** Standalone payments — the ones not attached to any single sale. */
  paymentsFor(clientId: Id): Payment[] {
    return this.data.paymentsForClient(clientId).sort((a, b) => b.date.localeCompare(a.date));
  }

  addClient(input: CreateClientInput) {
    return this.data.addClient(input);
  }

  addPayment(clientId: Id, amount: number, date: string) {
    return this.data.addPayment({ clientId, amount, date });
  }

  /* ── corrections, root permission only ──────────────────────────────── */

  updateClient(clientId: Id, input: UpdateClientInput) {
    return this.data.updateClient(clientId, input);
  }

  /** Their sales and payments stay in the ledger — see `DataStore`. */
  removeClient(clientId: Id) {
    return this.data.removeClient(clientId);
  }

  updatePayment(paymentId: Id, input: UpdatePaymentInput) {
    return this.data.updatePayment(paymentId, input);
  }

  removePayment(paymentId: Id) {
    return this.data.removePayment(paymentId);
  }

  /* ── the client statement ────────────────────────────────────────────────
     Not derived here, unlike every balance above it. The document covers a
     period rather than the present, and it is the one the customer receives —
     so it comes from the server, which renders the preview and the spreadsheet
     from a single query and cannot let the two disagree.
     ─────────────────────────────────────────────────────────────────────── */

  loadReport(clientId: Id, range: SalesReportRange): Promise<SalesReport> {
    return this.data.loadClientReport(clientId, range);
  }

  reportUrl(clientId: Id, range: SalesReportRange): string {
    return this.data.clientReportUrl(clientId, range);
  }
}
