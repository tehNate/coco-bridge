'use strict';

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

const now = () => new Date().toISOString();

class Store {
  constructor(file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new Database(file);
    this.db.pragma('journal_mode = WAL');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS deposits (
        source_tx_hash TEXT PRIMARY KEY,
        avax_tx_hash TEXT,
        log_index INTEGER,
        asset TEXT NOT NULL,
        amount TEXT NOT NULL,
        coco_address TEXT NOT NULL,
        coco_deposit_id INTEGER,
        status TEXT NOT NULL,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS withdrawals (
        withdrawal_id INTEGER PRIMARY KEY,
        coco_block INTEGER,
        asset_id INTEGER NOT NULL,
        amount TEXT NOT NULL,
        destination TEXT NOT NULL,
        avax_tx_hash TEXT,
        status TEXT NOT NULL,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS deposits_status ON deposits(status);
      CREATE INDEX IF NOT EXISTS withdrawals_status ON withdrawals(status);
    `);

    this.q = {
      getMeta: this.db.prepare('SELECT value FROM meta WHERE key = ?'),
      setMeta: this.db.prepare(
        'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      ),
      getDeposit: this.db.prepare(
        'SELECT * FROM deposits WHERE source_tx_hash = ?'
      ),
      insertDeposit: this.db.prepare(`
        INSERT OR IGNORE INTO deposits
          (source_tx_hash, avax_tx_hash, log_index, asset, amount, coco_address,
           coco_deposit_id, status, error, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?, ?)
      `),
      updateDeposit: this.db.prepare(`
        UPDATE deposits
           SET status = ?,
               coco_deposit_id = COALESCE(?, coco_deposit_id),
               avax_tx_hash = COALESCE(?, avax_tx_hash),
               error = ?,
               updated_at = ?
         WHERE source_tx_hash = ?
      `),
      retryDeposits: this.db.prepare(`
        SELECT * FROM deposits
         WHERE status IN ('pending', 'failed')
         ORDER BY created_at
         LIMIT ?
      `),
      getWithdrawal: this.db.prepare(
        'SELECT * FROM withdrawals WHERE withdrawal_id = ?'
      ),
      insertWithdrawal: this.db.prepare(`
        INSERT OR IGNORE INTO withdrawals
          (withdrawal_id, coco_block, asset_id, amount, destination,
           avax_tx_hash, status, error, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, NULL, ?, NULL, ?, ?)
      `),
      updateWithdrawal: this.db.prepare(`
        UPDATE withdrawals
           SET status = ?,
               avax_tx_hash = COALESCE(?, avax_tx_hash),
               error = ?,
               updated_at = ?
         WHERE withdrawal_id = ?
      `),
      retryWithdrawals: this.db.prepare(`
        SELECT * FROM withdrawals
         WHERE status IN ('pending', 'failed')
         ORDER BY created_at
         LIMIT ?
      `),
    };
  }

  getMeta(key) {
    const row = this.q.getMeta.get(key);
    return row ? row.value : null;
  }

  setMeta(key, value) {
    this.q.setMeta.run(key, String(value));
  }

  getDeposit(sourceTxHash) {
    return this.q.getDeposit.get(sourceTxHash) || null;
  }

  insertDeposit(row) {
    const t = now();
    this.q.insertDeposit.run(
      row.source_tx_hash,
      row.avax_tx_hash || null,
      row.log_index ?? null,
      row.asset,
      String(row.amount),
      row.coco_address,
      row.status || 'pending',
      t,
      t
    );
  }

  updateDeposit(sourceTxHash, status, depositId, txHash, error) {
    this.q.updateDeposit.run(
      status,
      depositId ?? null,
      txHash ?? null,
      error ?? null,
      now(),
      sourceTxHash
    );
  }

  retryDeposits(limit = 10) {
    return this.q.retryDeposits.all(limit);
  }

  getWithdrawal(id) {
    return this.q.getWithdrawal.get(id) || null;
  }

  insertWithdrawal(row) {
    const t = now();
    this.q.insertWithdrawal.run(
      row.withdrawal_id,
      row.coco_block ?? null,
      row.asset_id,
      String(row.amount),
      row.destination,
      row.status || 'pending',
      t,
      t
    );
  }

  updateWithdrawal(id, status, txHash, error) {
    this.q.updateWithdrawal.run(
      status,
      txHash ?? null,
      error ?? null,
      now(),
      id
    );
  }

  retryWithdrawals(limit = 10) {
    return this.q.retryWithdrawals.all(limit);
  }

  close() {
    this.db.close();
  }
}

module.exports = { Store };
