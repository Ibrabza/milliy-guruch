import { makeAutoObservable } from 'mobx';

import { allocateClientPayments } from '../shared/lib/calc.ts';
import type { ClientBalance, ClientLedger } from '../shared/lib/calc.ts';
import type {
  Client,
  CreateClientInput,
  Id,
  Payment,
  Sale,
  UpdateClientInput,
  UpdatePaymentInput,
} from '../shared/api/types.ts';
import type { DataStore } from './DataStore.ts';

export interface ClientRow {
  client: Client;
  balance: ClientBalance;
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

  /** The clients table: every client with their running loan and paid totals. */
  get rows(): ClientRow[] {
    return this.data.clients.map((client) => ({
      client,
      balance: this.balanceFor(client.id),
    }));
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
    return allocateClientPayments(
      this.data.salesForClient(clientId),
      this.data.paymentsForClient(clientId),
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
}
