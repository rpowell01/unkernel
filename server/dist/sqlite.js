import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { CoordinatorDatabase } from "./db.js";
import { query } from "./db-query.js";
const SQLITE_BUSY = 5;
const now = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
const schema = `
  CREATE TABLE IF NOT EXISTS jaunt_machines (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, encrypted INTEGER NOT NULL,
    seq INTEGER, lease_id TEXT, expires_at TEXT, host_id TEXT, last_save TEXT, size INTEGER,
    created_at TEXT NOT NULL DEFAULT (${now}), deleted_at TEXT, browser_guard INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS jaunt_manifests (
    machine_id TEXT NOT NULL REFERENCES jaunt_machines(id), seq INTEGER NOT NULL,
    manifest TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (${now}),
    mirrored INTEGER NOT NULL DEFAULT 0, label TEXT, rolled_back_from INTEGER,
    PRIMARY KEY (machine_id, seq)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS jaunt_manifest_label ON jaunt_manifests(machine_id, label);
  CREATE TABLE IF NOT EXISTS jaunt_chunks (
    machine_id TEXT NOT NULL REFERENCES jaunt_machines(id), hash TEXT NOT NULL,
    touched_at TEXT NOT NULL DEFAULT (${now}), PRIMARY KEY (machine_id, hash)
  );
  CREATE TABLE IF NOT EXISTS jaunt_manifest_chunks (
    machine_id TEXT NOT NULL, seq INTEGER NOT NULL, hash TEXT NOT NULL,
    PRIMARY KEY (machine_id, seq, hash),
    FOREIGN KEY (machine_id, seq) REFERENCES jaunt_manifests(machine_id, seq) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS jaunt_manifest_chunks_lookup ON jaunt_manifest_chunks(machine_id, hash);
  CREATE TABLE IF NOT EXISTS jaunt_shares (
    id TEXT PRIMARY KEY, machine_id TEXT NOT NULL, seq INTEGER NOT NULL, digest TEXT NOT NULL, expires_at TEXT NOT NULL,
    FOREIGN KEY (machine_id, seq) REFERENCES jaunt_manifests(machine_id, seq) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS jaunt_shares_checkpoint ON jaunt_shares(machine_id, seq, expires_at);
`;
async function retryBusy(job) {
    const deadline = performance.now() + 5000;
    for (;;) {
        try {
            return job();
        }
        catch (error) {
            const code = error.errcode;
            if (code === undefined || (code & 0xff) !== SQLITE_BUSY || performance.now() >= deadline)
                throw error;
            await delay(20);
        }
    }
}
class SqliteConnection {
    db;
    tail = Promise.resolve();
    constructor(path) { this.db = new DatabaseSync(path, { enableForeignKeyConstraints: true }); }
    execute(text, values) {
        return this.db.prepare(text).all(...values.map((value) => typeof value === "boolean" ? Number(value) : value));
    }
    enqueue(job) {
        // Keep requests on this connection out of an open transaction, including during object deletion.
        const result = this.tail.then(job);
        this.tail = result.then(() => undefined, () => undefined);
        return result;
    }
    query = query("sqlite", (text, values) => this.enqueue(() => retryBusy(() => this.execute(text, values))));
    transaction(job) {
        return this.enqueue(async () => {
            await retryBusy(() => this.db.exec("BEGIN IMMEDIATE"));
            try {
                const sql = query("sqlite", async (text, values) => this.execute(text, values));
                const result = await job(sql);
                this.db.exec("COMMIT");
                return result;
            }
            catch (error) {
                if (this.db.isTransaction)
                    this.db.exec("ROLLBACK");
                throw error;
            }
        });
    }
    async migrate() {
        await this.enqueue(() => retryBusy(() => this.db.exec("PRAGMA journal_mode = WAL")));
        await this.transaction(async () => this.db.exec(schema));
    }
    close() { return this.enqueue(() => { if (this.db.isOpen)
        this.db.close(); }); }
}
export class SqliteDatabase extends CoordinatorDatabase {
    sqlite;
    constructor(path) {
        const sqlite = new SqliteConnection(path);
        super(sqlite);
        this.sqlite = sqlite;
    }
    migrate() { return this.sqlite.migrate(); }
}
//# sourceMappingURL=sqlite.js.map