import { createHash, randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const inviteFields = 'id, name, email, created_at AS createdAt, revoked_at AS revokedAt';

function digest(token) {
  if (typeof token !== 'string' || !token) throw new TypeError('A token is required.');
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function decodeClaim(row) {
  return row ? JSON.parse(row.data) : null;
}

function claimValues(claim) {
  if (typeof claim?.id !== 'string' || !claim.id || typeof claim.status !== 'string' || !claim.status) {
    throw new TypeError('A claim must have an ID and status.');
  }
  return [claim.status, claim.receiptSha256 ?? claim.receipt?.sha256 ?? null, JSON.stringify(claim)];
}

export function openStore(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const filename = join(directory, 'reimbursements.sqlite3');
  closeSync(openSync(filename, 'a', 0o600));
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;

    CREATE TABLE IF NOT EXISTS claims (
      id TEXT PRIMARY KEY,
      tracking_hash TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL,
      receipt_hash TEXT,
      data TEXT NOT NULL
    ) STRICT;

    CREATE INDEX IF NOT EXISTS claims_receipt_hash ON claims (receipt_hash);
    CREATE INDEX IF NOT EXISTS claims_status ON claims (status);

    CREATE TABLE IF NOT EXISTS invites (
      id TEXT PRIMARY KEY,
      code_hash TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      created_at TEXT NOT NULL,
      revoked_at TEXT
    ) STRICT;
  `);

  const claims = db.prepare('SELECT data FROM claims ORDER BY rowid DESC');
  const claimById = db.prepare('SELECT data FROM claims WHERE id = ?');
  const claimByTrackingHash = db.prepare('SELECT data FROM claims WHERE tracking_hash = ?');
  const insertClaim = db.prepare('INSERT INTO claims (id, tracking_hash, status, receipt_hash, data) VALUES (?, ?, ?, ?, ?)');
  const writeClaim = db.prepare('UPDATE claims SET status = ?, receipt_hash = ?, data = ? WHERE id = ?');
  const findReceipt = db.prepare('SELECT 1 FROM claims WHERE receipt_hash = ? AND id IS NOT ? LIMIT 1');
  const invites = db.prepare(`SELECT ${inviteFields} FROM invites ORDER BY rowid DESC`);
  const inviteById = db.prepare(`SELECT ${inviteFields} FROM invites WHERE id = ?`);
  const activeInvite = db.prepare(`SELECT ${inviteFields} FROM invites WHERE code_hash = ? AND revoked_at IS NULL`);
  const insertInvite = db.prepare('INSERT INTO invites (id, code_hash, name, email, created_at) VALUES (?, ?, ?, ?, ?)');
  const revokeInvite = db.prepare('UPDATE invites SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?');

  function transact(callback) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = callback();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return {
    listClaims() {
      return claims.all().map(decodeClaim);
    },

    getClaim(id) {
      return decodeClaim(claimById.get(id));
    },

    getTrackedClaim(token) {
      if (typeof token !== 'string' || !token) return null;
      return decodeClaim(claimByTrackingHash.get(digest(token)));
    },

    addClaim(claim, trackingToken, inviteCode) {
      const trackingHash = digest(trackingToken);
      const values = claimValues(claim);
      return transact(() => {
        const validInvite = typeof inviteCode === 'string' && inviteCode && activeInvite.get(digest(inviteCode));
        if (inviteCode !== undefined && !validInvite) {
          const error = new Error('This submission invite is invalid or revoked.');
          error.code = 'INVALID_INVITE';
          throw error;
        }
        insertClaim.run(claim.id, trackingHash, ...values);
        return claim;
      });
    },

    updateClaim(id, updater) {
      return transact(() => {
        const current = decodeClaim(claimById.get(id));
        if (!current) return null;
        const updated = updater(structuredClone(current));
        if (updated === undefined) return current;
        if (updated?.id !== id) throw new TypeError('A claim update must keep its original ID.');
        writeClaim.run(...claimValues(updated), id);
        return updated;
      });
    },

    hasReceipt(hash, excludeId = null) {
      return Boolean(hash && findReceipt.get(hash, excludeId));
    },

    listInvites() {
      return invites.all();
    },

    addInvite({ name, email, code }) {
      const id = randomUUID();
      const createdAt = new Date().toISOString();
      insertInvite.run(id, digest(code), name, email, createdAt);
      return { id, name, email, createdAt, revokedAt: null };
    },

    getInvite(code) {
      if (typeof code !== 'string' || !code) return null;
      return activeInvite.get(digest(code)) ?? null;
    },

    revokeInvite(id) {
      return transact(() => {
        revokeInvite.run(new Date().toISOString(), id);
        return inviteById.get(id) ?? null;
      });
    },

    close() {
      db.close();
    },
  };
}
