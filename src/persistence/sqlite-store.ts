import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  LegAttemptRecord,
  LegName,
  OperationRecord,
  PersistedLegReceipt,
  PersistedStrategyRecord,
  PreparedActionBinding,
  StrategyPolicy,
  WithdrawalRecord,
} from '../domain/types.js';

export interface StoredAuthChallenge {
  readonly nonce: string;
  readonly address: string;
  readonly message: string;
  readonly issuedAtMs: number;
  readonly expiresAtMs: number;
  readonly consumedAtMs: number | null;
}

export interface StoredAuthSession {
  readonly tokenHash: string;
  readonly address: string;
  readonly issuedAtMs: number;
  readonly expiresAtMs: number;
  readonly revokedAtMs: number | null;
}
import type { AuthoritativeAccountState, CapabilityStatus } from '../domain/service.js';
import type {
  ManagedAccountRecord,
  ManagedEventRecord,
  ManagedKeeperLease,
  ManagedOperationRecord,
  ManagedPreparedTxBinding,
  ManagedWithdrawalRequest,
} from '../managed/vida-managed-types.js';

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
  private txDepth = 0;
  private savepointSeq = 0;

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

      CREATE TABLE IF NOT EXISTS prepared_action_bindings (
        operation_id TEXT NOT NULL,
        leg TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        prepared_at_ms INTEGER NOT NULL,
        PRIMARY KEY (operation_id, leg)
      );

      CREATE TABLE IF NOT EXISTS auth_challenges (
        nonce TEXT PRIMARY KEY,
        address TEXT NOT NULL,
        message TEXT NOT NULL,
        issued_at_ms INTEGER NOT NULL,
        expires_at_ms INTEGER NOT NULL,
        consumed_at_ms INTEGER
      );

      CREATE TABLE IF NOT EXISTS auth_sessions (
        token_hash TEXT PRIMARY KEY,
        address TEXT NOT NULL,
        issued_at_ms INTEGER NOT NULL,
        expires_at_ms INTEGER NOT NULL,
        revoked_at_ms INTEGER
      );

      CREATE TABLE IF NOT EXISTS leg_attempts (
        operation_id TEXT NOT NULL,
        leg TEXT NOT NULL,
        attempt_no INTEGER NOT NULL,
        payload_json TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        PRIMARY KEY (operation_id, leg, attempt_no)
      );

      CREATE TABLE IF NOT EXISTS managed_accounts (
        owner_address TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS managed_operations (
        operation_id TEXT PRIMARY KEY,
        idempotency_key TEXT NOT NULL,
        owner_address TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        UNIQUE(owner_address, idempotency_key)
      );

      CREATE TABLE IF NOT EXISTS managed_prepared_txs (
        tx_id TEXT PRIMARY KEY,
        owner_address TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS managed_withdrawals (
        withdrawal_id TEXT PRIMARY KEY,
        owner_address TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS managed_events (
        event_id TEXT PRIMARY KEY,
        owner_address TEXT NOT NULL,
        kind TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS managed_keeper_leases (
        owner_address TEXT PRIMARY KEY,
        worker_id TEXT NOT NULL,
        lease_token TEXT NOT NULL,
        acquired_at_ms INTEGER NOT NULL,
        expires_at_ms INTEGER NOT NULL
      );
    `);
  }

  runInTransaction<T>(fn: () => T): T {
    if (this.txDepth === 0) {
      this.db.exec('BEGIN IMMEDIATE');
      this.txDepth = 1;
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
      } finally {
        this.txDepth = 0;
      }
    }

    this.savepointSeq += 1;
    const sp = `sp_${this.savepointSeq}`;
    this.db.exec(`SAVEPOINT ${sp}`);
    this.txDepth += 1;
    try {
      const result = fn();
      this.db.exec(`RELEASE SAVEPOINT ${sp}`);
      return result;
    } catch (err) {
      try {
        this.db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
        this.db.exec(`RELEASE SAVEPOINT ${sp}`);
      } catch {
        // ignore savepoint rollback error
      }
      throw err;
    } finally {
      this.txDepth -= 1;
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

  savePreparedActionBinding(binding: PreparedActionBinding): void {
    this.db
      .prepare(
        'INSERT INTO prepared_action_bindings (operation_id, leg, payload_json, prepared_at_ms) VALUES (?, ?, ?, ?) ON CONFLICT(operation_id, leg) DO UPDATE SET payload_json = excluded.payload_json, prepared_at_ms = excluded.prepared_at_ms',
      )
      .run(
        binding.operationId,
        binding.leg,
        jsonStringifyBigInt(binding),
        binding.preparedAtMs,
      );
  }

  loadPreparedActionBinding(
    operationId: string,
    leg: PreparedActionBinding['leg'],
  ): PreparedActionBinding | undefined {
    const row = this.db
      .prepare('SELECT payload_json FROM prepared_action_bindings WHERE operation_id = ? AND leg = ?')
      .get(operationId, leg) as { payload_json: string } | undefined;
    return row ? jsonParseBigInt<PreparedActionBinding>(row.payload_json) : undefined;
  }

  saveAuthChallenge(challenge: StoredAuthChallenge): void {
    this.db
      .prepare(
        'INSERT INTO auth_challenges (nonce, address, message, issued_at_ms, expires_at_ms, consumed_at_ms) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(
        challenge.nonce,
        challenge.address,
        challenge.message,
        challenge.issuedAtMs,
        challenge.expiresAtMs,
        challenge.consumedAtMs,
      );
  }

  loadAuthChallenge(nonce: string): StoredAuthChallenge | undefined {
    const row = this.db
      .prepare('SELECT * FROM auth_challenges WHERE nonce = ?')
      .get(nonce) as
      | {
          nonce: string;
          address: string;
          message: string;
          issued_at_ms: number;
          expires_at_ms: number;
          consumed_at_ms: number | null;
        }
      | undefined;
    if (!row) return undefined;
    return {
      nonce: row.nonce,
      address: row.address,
      message: row.message,
      issuedAtMs: row.issued_at_ms,
      expiresAtMs: row.expires_at_ms,
      consumedAtMs: row.consumed_at_ms,
    };
  }

  consumeAuthChallengeOnce(nonce: string, consumedAtMs: number): boolean {
    const info = this.db
      .prepare('UPDATE auth_challenges SET consumed_at_ms = ? WHERE nonce = ? AND consumed_at_ms IS NULL')
      .run(consumedAtMs, nonce);
    return Number(info.changes) > 0;
  }

  saveAuthSession(session: StoredAuthSession): void {
    this.db
      .prepare(
        'INSERT INTO auth_sessions (token_hash, address, issued_at_ms, expires_at_ms, revoked_at_ms) VALUES (?, ?, ?, ?, ?)',
      )
      .run(
        session.tokenHash,
        session.address,
        session.issuedAtMs,
        session.expiresAtMs,
        session.revokedAtMs,
      );
  }

  loadAuthSession(tokenHash: string): StoredAuthSession | undefined {
    const row = this.db
      .prepare('SELECT * FROM auth_sessions WHERE token_hash = ?')
      .get(tokenHash) as
      | {
          token_hash: string;
          address: string;
          issued_at_ms: number;
          expires_at_ms: number;
          revoked_at_ms: number | null;
        }
      | undefined;
    if (!row) return undefined;
    return {
      tokenHash: row.token_hash,
      address: row.address,
      issuedAtMs: row.issued_at_ms,
      expiresAtMs: row.expires_at_ms,
      revokedAtMs: row.revoked_at_ms,
    };
  }

  revokeAuthSession(tokenHash: string, revokedAtMs: number): void {
    this.db
      .prepare('UPDATE auth_sessions SET revoked_at_ms = ? WHERE token_hash = ?')
      .run(revokedAtMs, tokenHash);
  }

  saveLegAttempt(attempt: LegAttemptRecord): void {
    this.db
      .prepare(
        'INSERT INTO leg_attempts (operation_id, leg, attempt_no, payload_json, updated_at_ms) VALUES (?, ?, ?, ?, ?) ON CONFLICT(operation_id, leg, attempt_no) DO UPDATE SET payload_json = excluded.payload_json, updated_at_ms = excluded.updated_at_ms',
      )
      .run(
        attempt.operationId,
        attempt.leg,
        attempt.attemptNo,
        jsonStringifyBigInt(attempt),
        attempt.updatedAtMs,
      );
  }

  loadLegAttempts(operationId?: string, leg?: LegName): LegAttemptRecord[] {
    let rows: { payload_json: string }[];
    if (operationId && leg) {
      rows = this.db
        .prepare(
          'SELECT payload_json FROM leg_attempts WHERE operation_id = ? AND leg = ? ORDER BY attempt_no ASC',
        )
        .all(operationId, leg) as { payload_json: string }[];
    } else if (operationId) {
      rows = this.db
        .prepare(
          'SELECT payload_json FROM leg_attempts WHERE operation_id = ? ORDER BY attempt_no ASC',
        )
        .all(operationId) as { payload_json: string }[];
    } else {
      rows = this.db
        .prepare('SELECT payload_json FROM leg_attempts ORDER BY operation_id ASC, attempt_no ASC')
        .all() as { payload_json: string }[];
    }
    return rows.map((r) => jsonParseBigInt<LegAttemptRecord>(r.payload_json));
  }

  saveManagedAccount(record: ManagedAccountRecord): void {
    this.db
      .prepare(
        'INSERT INTO managed_accounts (owner_address, payload_json, updated_at_ms) VALUES (?, ?, ?) ON CONFLICT(owner_address) DO UPDATE SET payload_json = excluded.payload_json, updated_at_ms = excluded.updated_at_ms',
      )
      .run(record.ownerAddress, jsonStringifyBigInt(record), record.updatedAtMs);
  }

  loadManagedAccount(ownerAddress: string): ManagedAccountRecord | undefined {
    const row = this.db
      .prepare('SELECT payload_json FROM managed_accounts WHERE owner_address = ?')
      .get(ownerAddress) as { payload_json: string } | undefined;
    return row ? jsonParseBigInt<ManagedAccountRecord>(row.payload_json) : undefined;
  }

  loadAllManagedAccounts(): ManagedAccountRecord[] {
    const rows = this.db
      .prepare('SELECT payload_json FROM managed_accounts ORDER BY updated_at_ms DESC')
      .all() as { payload_json: string }[];
    return rows.map((r) => jsonParseBigInt<ManagedAccountRecord>(r.payload_json));
  }

  saveManagedOperation(op: ManagedOperationRecord): void {
    this.db
      .prepare(
        'INSERT INTO managed_operations (operation_id, idempotency_key, owner_address, payload_json, updated_at_ms) VALUES (?, ?, ?, ?, ?) ON CONFLICT(operation_id) DO UPDATE SET payload_json = excluded.payload_json, updated_at_ms = excluded.updated_at_ms',
      )
      .run(op.operationId, op.idempotencyKey, op.ownerAddress, jsonStringifyBigInt(op), op.updatedAtMs);
  }

  loadManagedOperations(ownerAddress?: string): ManagedOperationRecord[] {
    const rows = (
      ownerAddress
        ? this.db
            .prepare(
              'SELECT payload_json FROM managed_operations WHERE owner_address = ? ORDER BY updated_at_ms DESC',
            )
            .all(ownerAddress)
        : this.db
            .prepare('SELECT payload_json FROM managed_operations ORDER BY updated_at_ms DESC')
            .all()
    ) as { payload_json: string }[];
    return rows.map((r) => jsonParseBigInt<ManagedOperationRecord>(r.payload_json));
  }

  loadManagedOperationByIdempotencyKey(
    ownerAddress: string,
    idempotencyKey: string,
  ): ManagedOperationRecord | undefined {
    const row = this.db
      .prepare('SELECT payload_json FROM managed_operations WHERE owner_address = ? AND idempotency_key = ?')
      .get(ownerAddress, idempotencyKey) as { payload_json: string } | undefined;
    return row ? jsonParseBigInt<ManagedOperationRecord>(row.payload_json) : undefined;
  }

  saveManagedPreparedTx(binding: ManagedPreparedTxBinding): void {
    this.db
      .prepare(
        'INSERT INTO managed_prepared_txs (tx_id, owner_address, payload_json, created_at_ms) VALUES (?, ?, ?, ?) ON CONFLICT(tx_id) DO UPDATE SET payload_json = excluded.payload_json',
      )
      .run(binding.txId, binding.ownerAddress, jsonStringifyBigInt(binding), binding.createdAtMs);
  }

  loadManagedPreparedTx(txId: string): ManagedPreparedTxBinding | undefined {
    const row = this.db
      .prepare('SELECT payload_json FROM managed_prepared_txs WHERE tx_id = ?')
      .get(txId) as { payload_json: string } | undefined;
    return row ? jsonParseBigInt<ManagedPreparedTxBinding>(row.payload_json) : undefined;
  }

  saveManagedWithdrawal(req: ManagedWithdrawalRequest): void {
    this.db
      .prepare(
        'INSERT INTO managed_withdrawals (withdrawal_id, owner_address, payload_json, updated_at_ms) VALUES (?, ?, ?, ?) ON CONFLICT(withdrawal_id) DO UPDATE SET payload_json = excluded.payload_json, updated_at_ms = excluded.updated_at_ms',
      )
      .run(req.withdrawalId, req.ownerAddress, jsonStringifyBigInt(req), req.updatedAtMs);
  }

  loadManagedWithdrawals(ownerAddress?: string): ManagedWithdrawalRequest[] {
    const rows = (
      ownerAddress
        ? this.db
            .prepare(
              'SELECT payload_json FROM managed_withdrawals WHERE owner_address = ? ORDER BY updated_at_ms DESC',
            )
            .all(ownerAddress)
        : this.db
            .prepare('SELECT payload_json FROM managed_withdrawals ORDER BY updated_at_ms DESC')
            .all()
    ) as { payload_json: string }[];
    return rows.map((r) => jsonParseBigInt<ManagedWithdrawalRequest>(r.payload_json));
  }

  appendManagedEvent(ev: ManagedEventRecord): void {
    this.db
      .prepare(
        'INSERT OR IGNORE INTO managed_events (event_id, owner_address, kind, payload_json, created_at_ms) VALUES (?, ?, ?, ?, ?)',
      )
      .run(ev.eventId, ev.ownerAddress, ev.kind, jsonStringifyBigInt(ev), ev.createdAtMs);
  }

  loadManagedEvents(ownerAddress?: string): ManagedEventRecord[] {
    const rows = (
      ownerAddress
        ? this.db
            .prepare(
              'SELECT payload_json FROM managed_events WHERE owner_address = ? ORDER BY created_at_ms DESC',
            )
            .all(ownerAddress)
        : this.db
            .prepare('SELECT payload_json FROM managed_events ORDER BY created_at_ms DESC')
            .all()
    ) as { payload_json: string }[];
    return rows.map((r) => jsonParseBigInt<ManagedEventRecord>(r.payload_json));
  }

  tryAcquireManagedLease(
    ownerAddress: string,
    workerId: string,
    leaseToken: string,
    ttlMs = 30_000,
    nowMs = Date.now(),
  ): ManagedKeeperLease | null {
    return this.runInTransaction(() => {
      const existing = this.db
        .prepare('SELECT * FROM managed_keeper_leases WHERE owner_address = ?')
        .get(ownerAddress) as
        | {
            owner_address: string;
            worker_id: string;
            lease_token: string;
            acquired_at_ms: number;
            expires_at_ms: number;
          }
        | undefined;
      if (existing && existing.expires_at_ms > nowMs && existing.lease_token !== leaseToken) {
        return null;
      }
      const expiresAtMs = nowMs + ttlMs;
      this.db
        .prepare(
          'INSERT INTO managed_keeper_leases (owner_address, worker_id, lease_token, acquired_at_ms, expires_at_ms) VALUES (?, ?, ?, ?, ?) ON CONFLICT(owner_address) DO UPDATE SET worker_id = excluded.worker_id, lease_token = excluded.lease_token, acquired_at_ms = excluded.acquired_at_ms, expires_at_ms = excluded.expires_at_ms',
        )
        .run(ownerAddress, workerId, leaseToken, nowMs, expiresAtMs);
      return {
        ownerAddress,
        workerId,
        leaseToken,
        acquiredAtMs: nowMs,
        expiresAtMs,
      };
    });
  }

  releaseManagedLease(ownerAddress: string, leaseToken: string): boolean {
    return this.runInTransaction(() => {
      const res = this.db
        .prepare('DELETE FROM managed_keeper_leases WHERE owner_address = ? AND lease_token = ?')
        .run(ownerAddress, leaseToken);
      return Number(res.changes ?? 0) > 0;
    });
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
