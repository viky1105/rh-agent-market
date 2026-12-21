import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { Pool, types } from 'pg';
import { config, postgresEarlyAccessMigrationPath, postgresMigrationPath, sqliteSchemaPath } from './config';

types.setTypeParser(1184, (value) => value);
types.setTypeParser(1114, (value) => value);
types.setTypeParser(1700, (value) => value);

export type SqlParam = string | number | boolean | null;

export interface Db {
  dialect: 'sqlite' | 'postgres';
  all<T>(sql: string, params?: SqlParam[]): Promise<T[]>;
  get<T>(sql: string, params?: SqlParam[]): Promise<T | undefined>;
  run(sql: string, params?: SqlParam[]): Promise<{ id: number }>;
  exec(sql: string): Promise<void>;
}

let db: Db | null = null;
let sqliteChain: Promise<unknown> = Promise.resolve();

function enqueue<T>(fn: () => Promise<T> | T): Promise<T> {
  const next = sqliteChain.then(fn, fn);
  sqliteChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function toPg(sql: string): string {
  let index = 0;
  return sql.replace(/\?/g, () => `$${++index}`);
}

export async function getDb(): Promise<Db> {
  if (db) return db;
  if (config.databaseUrl) {
    db = await openPostgres(config.databaseUrl);
  } else {
    db = openSqlite(config.sqlitePath);
  }
  return db;
}

export async function closeDb(): Promise<void> {
  db = null;
}

function openSqlite(file: string): Db {
  if (file !== ':memory:') {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }
  const sqlite = new Database(file);
  sqlite.pragma('foreign_keys = ON');
  sqlite.exec(fs.readFileSync(sqliteSchemaPath(), 'utf8'));
  return {
    dialect: 'sqlite',
    all: (sql, params = []) => enqueue(async () => sqlite.prepare(sql).all(...params) as never),
    get: (sql, params = []) => enqueue(async () => sqlite.prepare(sql).get(...params) as never),
    run: (sql, params = []) =>
      enqueue(async () => {
        const isInsert = sql.trim().toLowerCase().startsWith('insert');
        const canReturnId = isInsert && !/returning/i.test(sql) && !/platform_settings/i.test(sql);
        const statement = canReturnId ? `${sql} RETURNING id` : sql;
        if (canReturnId || /returning/i.test(sql)) {
          const row = sqlite.prepare(statement).get(...params) as { id?: number } | undefined;
          return { id: row?.id ?? 0 };
        }
        sqlite.prepare(sql).run(...params);
        return { id: 0 };
      }),
    exec: (sql) => enqueue(async () => {
      sqlite.exec(sql);
    }),
  };
}

async function openPostgres(url: string): Promise<Db> {
  const needsSsl = /supabase\.co|sslmode=require/i.test(url);
  const pool = new Pool({
    connectionString: url,
    max: 8,
    ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
  });
  const existing = await pool.query(`select to_regclass('public.users') as name`);
  if (!existing.rows[0]?.name) {
    const migration = fs.readFileSync(postgresMigrationPath(), 'utf8');
    await pool.query(migration);
  }
  const waitlist = await pool.query(`select to_regclass('public.early_access_waitlist') as name`);
  if (!waitlist.rows[0]?.name) {
    const migration = fs.readFileSync(postgresEarlyAccessMigrationPath(), 'utf8');
    await pool.query(migration);
  }
  return {
    dialect: 'postgres',
    all: async (sql, params = []) => {
      const result = await pool.query(toPg(sql), params);
      return result.rows;
    },
    get: async (sql, params = []) => {
      const result = await pool.query(toPg(sql), params);
      return result.rows[0];
    },
    run: async (sql, params = []) => {
      const statement =
        sql.trim().toLowerCase().startsWith('insert') && !/returning/i.test(sql) && !/platform_settings/i.test(sql)
          ? `${sql} RETURNING id`
          : sql;
      const result = await pool.query(toPg(statement), params);
      return { id: Number(result.rows[0]?.id ?? 0) };
    },
    exec: async (sql) => {
      await pool.query(sql);
    },
  };
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function num(value: unknown): number {
  if (value == null || value === '') return 0;
  return Number(value);
}

export function json<T>(value: unknown, fallback: T): T {
  if (value == null) return fallback;
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  return value as T;
}

export function flag(value: unknown): boolean {
  return value === true || value === 1 || value === '1';
}
