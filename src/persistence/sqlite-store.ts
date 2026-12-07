import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  OperationRecord,
  PersistedLegReceipt,
  PersistedStrategyRecord,
  StrategyPolicy,
  WithdrawalRecord,
} from '../domain/types.js';
import type { AuthoritativeAccountState, CapabilityStatus } from '../domain/service.js';

function jsonStringifyBigInt(value: unknown): string {
  return JSON.stringify(value, (_k, v) =>
    typeof v === 'bigint' ? { __bigint: v.toString() } : v,
  );
}

function jsonParseBigInt<T>(raw: string): T {
  return JSON.parse(raw, (_k, v) =>
    v && typeof v === 'object' && '__bigint' in v && typeof (v as { __bigint: unknown }).__bigint === 'string'
      ? BigInt((v as { __bigint: string }).__bigint)
      : v,
  ) as T;
}

/**
 * Minimal durable ACID transactional store backed by Node 24's built-in node:sqlite.
 * Persists authoritative account state, operation intents, reservations, prepared tx messages,
 * per-leg receipts, strategies, withdrawals, and deduplicated ledger events across restarts.
 */
export class VidaSqliteStore {
  readonly db: DatabaseSync;

  constructor(readonly dbPath: string) {
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
    }
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS coordinator_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS authoritative_accounts (
        account_id TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS trusted_capabilities (
        route_id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS account_reservations (
        account_id TEXT PRIMARY KEY,
        reserved_quote_atomic TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS operations (
        operation_id TEXT PRIMARY KEY,
        idempotency_key TEXT NOT NULL UNIQUE,
        account_id TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS leg_receipts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        operation_id TEXT NOT NULL,
        leg TEXT NOT NULL,
        signature TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        verified_at_ms INTEGER NOT NULL,
        UNIQUE(operation_id, leg, signature)
      );

      CREATE TABLE IF NOT EXISTS strategies (
        strategy_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS withdrawals (
        withdrawal_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ledger_events (
        economic_key TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        event_kind TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        recorded_at_ms INTEGER NOT NULL
      );
    `);
  }

  runInTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  }

  getSeq(): number {
    const row = this.db
      .prepare('SELECT value FROM coordinator_meta WHERE key = ?')
      .get('operation_seq') as { value: string } | undefined;
    return row ? Number(row.value) : 0;
  }

  saveSeq(seq: number): void {
    this.db
      .prepare(
        'INSERT INTO coordinator_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run('operation_seq', String(seq));
  }

  saveAccountState(accountId: string, state: AuthoritativeAccountState): void {
    this.db
      .prepare(
        'INSERT INTO authoritative_accounts (account_id, payload_json, updated_at_ms) VALUES (?, ?, ?) ON CONFLICT(account_id) DO UPDATE SET payload_json = excluded.payload_json, updated_at_ms = excluded.updated_at_ms',
      )
      .run(accountId, jsonStringifyBigInt(state), Date.now());
  }

  loadAllAccountStates(): Map<string, AuthoritativeAccountState> {
    const rows = this.db
      .prepare('SELECT account_id, payload_json FROM authoritative_accounts')
      .all() as { account_id: string; payload_json: string }[];
    const map = new Map<string, AuthoritativeAccountState>();
    for (const row of rows) {
      map.set(row.account_id, jsonParseBigInt<AuthoritativeAccountState>(row.payload_json));
    }
    return map;
  }

  saveTrustedCapability(routeId: string, status: CapabilityStatus): void {
    this.db
      .prepare(
        'INSERT INTO trusted_capabilities (route_id, status, updated_at_ms) VALUES (?, ?, ?) ON CONFLICT(route_id) DO UPDATE SET status = excluded.status, updated_at_ms = excluded.updated_at_ms',
      )
      .run(routeId, status, Date.now());
  }

  loadTrustedCapabilities(): Map<string, CapabilityStatus> {
    const rows = this.db
      .prepare('SELECT route_id, status FROM trusted_capabilities')
      .all() as { route_id: string; status: CapabilityStatus }[];
    const map = new Map<string, CapabilityStatus>();
    for (const row of rows) {
      map.set(row.route_id, row.status);
    }
    return map;
  }

  saveReservedQuote(accountId: string, reservedAtomic: bigint): void {
    this.db
      .prepare(
        'INSERT INTO account_reservations (account_id, reserved_quote_atomic) VALUES (?, ?) ON CONFLICT(account_id) DO UPDATE SET reserved_quote_atomic = excluded.reserved_quote_atomic',
      )
      .run(accountId, reservedAtomic.toString());
  }

  loadAllReservations(): Map<string, bigint> {
    const rows = this.db
      .prepare('SELECT account_id, reserved_quote_atomic FROM account_reservations')
      .all() as { account_id: string; reserved_quote_atomic: string }[];
    const map = new Map<string, bigint>();
    for (const row of rows) {
      map.set(row.account_id, BigInt(row.reserved_quote_atomic));
    }
    return map;
  }

  saveOperation(op: OperationRecord): void {
    this.db
      .prepare(
        'INSERT INTO operations (operation_id, idempotency_key, account_id, payload_json, updated_at_ms) VALUES (?, ?, ?, ?, ?) ON CONFLICT(operation_id) DO UPDATE SET payload_json = excluded.payload_json, updated_at_ms = excluded.updated_at_ms',
      )
      .run(op.operationId, op.idempotencyKey, op.accountId, jsonStringifyBigInt(op), Date.now());
  }

  loadAllOperations(): OperationRecord[] {
    const rows = this.db
      .prepare('SELECT payload_json FROM operations ORDER BY created_at_ms ASC, operation_id ASC')
      .all() as { payload_json: string }[];
    // Notice SQLite table doesn't have created_at_ms column; sort in JS after parse cleanly
    return rows
      .map((r) => jsonParseBigInt<OperationRecord>(r.payload_json))
      .sort((a, b) => a.createdAtMs - b.createdAtMs);
  }

  loadAllOperationsRaw(): OperationRecord[] {
    const rows = this.db
      .prepare('SELECT payload_json FROM operations ORDER BY rowid ASC')
      .all() as { payload_json: string }[];
    return rows.map((r) => jsonParseBigInt<OperationRecord>(r.payload_json));
  }

  saveLegReceipt(receipt: PersistedLegReceipt): void {
    this.db
      .prepare(
        'INSERT OR REPLACE INTO leg_receipts (operation_id, leg, signature, payload_json, verified_at_ms) VALUES (?, ?, ?, ?, ?)',
      )
      .run(
        receipt.operationId,
        receipt.leg,
        receipt.signature,
        jsonStringifyBigInt(receipt),
        receipt.verifiedAtMs,
      );
  }

  loadLegReceipts(operationId?: string): PersistedLegReceipt[] {
    const rows = (
      operationId
        ? this.db
            .prepare('SELECT payload_json FROM leg_receipts WHERE operation_id = ? ORDER BY id ASC')
            .all(operationId)
        : this.db.prepare('SELECT payload_json FROM leg_receipts ORDER BY id ASC').all()
    ) as { payload_json: string }[];
    return rows.map((r) => jsonParseBigInt<PersistedLegReceipt>(r.payload_json));
  }

  saveWithdrawal(w: WithdrawalRecord): void {
    this.db
      .prepare(
        'INSERT INTO withdrawals (withdrawal_id, account_id, payload_json, updated_at_ms) VALUES (?, ?, ?, ?) ON CONFLICT(withdrawal_id) DO UPDATE SET payload_json = excluded.payload_json, updated_at_ms = excluded.updated_at_ms',
      )
      .run(w.withdrawalId, w.accountId, jsonStringifyBigInt(w), Date.now());
  }

  loadAllWithdrawals(): WithdrawalRecord[] {
    const rows = this.db
      .prepare('SELECT payload_json FROM withdrawals ORDER BY rowid ASC')
      .all() as { payload_json: string }[];
    return rows.map((r) => jsonParseBigInt<WithdrawalRecord>(r.payload_json));
  }

  saveStrategy(strategy: PersistedStrategyRecord): void {
    this.db
      .prepare(
        'INSERT INTO strategies (strategy_id, account_id, payload_json, updated_at_ms) VALUES (?, ?, ?, ?) ON CONFLICT(strategy_id) DO UPDATE SET payload_json = excluded.payload_json, updated_at_ms = excluded.updated_at_ms',
      )
      .run(
        strategy.strategyId,
        strategy.accountId,
        jsonStringifyBigInt(strategy),
        strategy.updatedAtMs,
      );
  }

  loadStrategies(accountId?: string): PersistedStrategyRecord[] {
    const rows = (
      accountId
        ? this.db
            .prepare('SELECT payload_json FROM strategies WHERE account_id = ? ORDER BY updated_at_ms DESC')
            .all(accountId)
        : this.db
            .prepare('SELECT payload_json FROM strategies ORDER BY updated_at_ms DESC')
            .all()
    ) as { payload_json: string }[];
    return rows.map((r) => jsonParseBigInt<PersistedStrategyRecord>(r.payload_json));
  }

  recordLedgerEventOnce(params: {
    economicKey: string;
    accountId: string;
    eventKind: string;
    payload: unknown;
  }): boolean {
    const info = this.db
      .prepare(
        'INSERT OR IGNORE INTO ledger_events (economic_key, account_id, event_kind, payload_json, recorded_at_ms) VALUES (?, ?, ?, ?, ?)',
      )
      .run(
        params.economicKey,
        params.accountId,
        params.eventKind,
        jsonStringifyBigInt(params.payload),
        Date.now(),
      );
    return Number(info.changes) > 0;
  }

  loadLedgerEvents(accountId?: string): {
    economicKey: string;
    accountId: string;
    eventKind: string;
    payload: unknown;
    recordedAtMs: number;
  }[] {
    const rows = (
      accountId
        ? this.db
            .prepare('SELECT * FROM ledger_events WHERE account_id = ? ORDER BY recorded_at_ms ASC')
            .all(accountId)
        : this.db.prepare('SELECT * FROM ledger_events ORDER BY recorded_at_ms ASC').all()
    ) as {
      economic_key: string;
      account_id: string;
      event_kind: string;
      payload_json: string;
      recorded_at_ms: number;
    }[];
    return rows.map((r) => ({
      economicKey: r.economic_key,
      accountId: r.account_id,
      eventKind: r.event_kind,
      payload: jsonParseBigInt(r.payload_json),
      recordedAtMs: r.recorded_at_ms,
    }));
  }

  close(): void {
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // ignore if in-memory or already closed
    }
    this.db.close();
  }
}

export type { StrategyPolicy };
