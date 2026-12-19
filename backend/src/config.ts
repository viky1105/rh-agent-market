import fs from 'node:fs';
import path from 'node:path';

export const REAL_MONEY_EXECUTION_ENABLED = false as const;

export const config = {
  port: Number(process.env.PORT || 4000),
  jwtSecret: process.env.JWT_SECRET || 'dev-only-change-me',
  databaseUrl: process.env.DATABASE_URL || '',
  sqlitePath: process.env.SQLITE_PATH || path.join(process.cwd(), 'data', 'vireo.db'),
  quantUrl: process.env.QUANT_URL || 'http://127.0.0.1:8000',
  quantApiKey: process.env.QUANT_API_KEY || 'dev-quant-key',
  corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:5173',
  seedDemo:
    process.env.SEED_DEMO === 'true' ||
    (process.env.SEED_DEMO !== 'false' && process.env.NODE_ENV !== 'production'),
  demoPassword: process.env.DEMO_PASSWORD || 'DemoPaper123!',
  sentryDsn: process.env.SENTRY_DSN || '',
  orchestratorMs: Number(process.env.ORCHESTRATOR_MS || 30000),
  dataDir: process.env.QUANT_DATA_DIR || path.resolve(process.cwd(), '..', 'quant-engine', 'data'),
};

export function assertRealMoneyDisabled(): void {
  if (process.env.REAL_MONEY_EXECUTION === 'true') {
    console.error('REAL_MONEY_EXECUTION=true was ignored. Real-money execution is hard-disabled in this build.');
  }
}

export function readSql(file: string): string {
  return fs.readFileSync(file, 'utf8');
}

export function sqliteSchemaPath(): string {
  return path.join(__dirname, 'schema.sqlite.sql');
}

export function postgresMigrationPath(): string {
  return path.resolve(__dirname, '..', '..', 'supabase', 'migrations', '001_initial_schema.sql');
}
