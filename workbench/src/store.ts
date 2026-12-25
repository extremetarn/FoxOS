import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, chmodSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve, join } from 'node:path'
import { createHash } from 'node:crypto'

export interface Tx {
  savepoint<T>(fn: () => T): T
  get<T>(collection: string, key: string): T | undefined
  list<T>(collection: string): T[]
  listInProject<T>(collection: string, projectId: string): T[]
  put(collection: string, key: string, value: unknown): void
  putBlob(projectId: string, bytes: Uint8Array): string
  getBlob(projectId: string, sha256: string): Uint8Array | undefined
}

export const MAX_BLOB = 8 * 1024 * 1024
const hash = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
export const home = () => resolve(process.env.FOXOS_HOME || join(homedir(), '.foxos', 'local'))

/** A connection per process. Reserve the writer BEFORE checking the base revision.
 * A write, its event and its receipt always commit as one operation.
 */
export class Store {
  #db: DatabaseSync
  #running = false
  #statements = new Map<string, ReturnType<DatabaseSync['prepare']>>()
  constructor(dir = home()) {
    if (dir !== ':memory:') mkdirSync(dir, { recursive: true, mode: 0o700 })
    const file = dir === ':memory:' ? dir : join(dir, 'workbench.sqlite')
    this.#db = new DatabaseSync(file, { timeout: 5000 })
    try {
      if (dir !== ':memory:' && process.platform !== 'win32') chmodSync(file, 0o600)
      const version = this.#db.prepare('PRAGMA user_version').get()?.user_version
      if (version !== 0 && version !== 1) throw Error('本机数据版本较新，请升级 FoxOS。')
      this.#db.exec(`
        PRAGMA journal_mode=WAL;
        PRAGMA synchronous=FULL;
        PRAGMA trusted_schema=OFF;
        PRAGMA foreign_keys=ON;
      `)
      if (!version)
        this.#db.exec(`
        BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS entries (
          bucket TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL CHECK(json_valid(value)),
          UNIQUE(bucket, key)
        );
        CREATE TABLE IF NOT EXISTS blobs (
          project TEXT NOT NULL, digest TEXT NOT NULL, bytes BLOB NOT NULL,
          PRIMARY KEY(project,digest)
        ) WITHOUT ROWID;
        PRAGMA user_version=1;
        COMMIT;
      `)
      this.#db.exec(
        "CREATE INDEX IF NOT EXISTS project_entries ON entries(bucket, json_extract(value,'$.projectId'))",
      )
    } catch (e) {
      this.#db.close()
      throw e
    }
  }

  #stmt(sql: string) {
    let st = this.#statements.get(sql)
    if (!st) {
      st = this.#db.prepare(sql)
      this.#statements.set(sql, st)
    }
    return st
  }

  version() {
    const changes = this.#stmt('SELECT total_changes() AS n').get()?.n
    return String(this.#stmt('PRAGMA data_version').get()?.data_version) + '-' + String(changes)
  }
  transact<T>(fn: (tx: Tx) => T): T {
    return this.#run(fn, true)
  }
  read<T>(fn: (tx: Pick<Tx, 'get' | 'list' | 'listInProject' | 'getBlob'>) => T): T {
    return this.#run(fn, false)
  }

  #run<T>(fn: (tx: Tx) => T, writable: boolean): T {
    if (this.#running) throw Error('不支持嵌套事务')
    this.#db.exec(writable ? 'BEGIN IMMEDIATE' : 'BEGIN')
    this.#running = true
    let active = true
    const check = (write = false) => {
      if (!active || (write && !writable)) throw Error('事务已结束或只读')
    }
    const tx: Tx = {
      savepoint: (fn) => {
        check(true)
        this.#db.exec('SAVEPOINT operation')
        try {
          const result = fn()
          if (result && typeof (result as { then?: unknown }).then === 'function')
            throw Error('仅支持同步操作')
          this.#db.exec('RELEASE operation')
          return result
        } catch (error) {
          this.#db.exec('ROLLBACK TO operation; RELEASE operation')
          throw error
        }
      },
      get: (bucket, key) => {
        check()
        const row = this.#stmt('SELECT value FROM entries WHERE bucket=? AND key=?').get(bucket, key)
        return row && JSON.parse(String(row.value))
      },
      list: (bucket) => {
        check()
        return this.#stmt('SELECT value FROM entries WHERE bucket=? ORDER BY rowid')
          .all(bucket)
          .map((row) => JSON.parse(String(row.value)))
      },
      listInProject: (bucket, project) => {
        check()
        return this.#stmt(
          "SELECT value FROM entries WHERE bucket=? AND json_extract(value,'$.projectId')=? ORDER BY rowid",
        )
          .all(bucket, project)
          .map((row) => JSON.parse(String(row.value)))
      },
      put: (bucket, key, value) => {
        check(true)
        this.#stmt(
          `INSERT INTO entries(bucket,key,value) VALUES(?,?,?)
          ON CONFLICT(bucket,key) DO UPDATE SET value=excluded.value`,
        ).run(bucket, key, JSON.stringify(value))
      },
      putBlob: (project, bytes) => {
        check(true)
        if (!project || !(bytes instanceof Uint8Array) || bytes.byteLength > MAX_BLOB)
          throw Error('附件需要项目编号，单个文件不能超过 8 MiB')
        const digest = hash(bytes)
        this.#stmt('INSERT INTO blobs VALUES(?,?,?) ON CONFLICT DO NOTHING').run(project, digest, bytes)
        return digest
      },
      getBlob: (project, digest) => {
        check()
        const bytes = this.#stmt('SELECT bytes FROM blobs WHERE project=? AND digest=?').get(project, digest)
          ?.bytes as Uint8Array | undefined
        if (bytes && hash(bytes) !== digest) throw Error('附件校验失败')
        return bytes
      },
    }
    try {
      const out = fn(tx)
      if (out && typeof (out as { then?: unknown }).then === 'function') {
        void Promise.resolve(out).catch(() => {})
        throw Error('事务回调必须同步')
      }
      this.#db.exec('COMMIT')
      return out
    } catch (err) {
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK')
      throw err
    } finally {
      active = this.#running = false
    }
  }
  close() {
    if (this.#running) throw Error('事务执行中')
    this.#db.close()
  }
}
