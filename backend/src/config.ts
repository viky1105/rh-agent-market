import fs from 'node:fs';
import path from 'node:path';

export const REAL_MONEY_EXECUTION_ENABLED = false as const;

export const config = {
  port: Number(process.env.PORT || 4000),
  jwtSecret: process.env.JWT_SECRET || 'dev-only-change-me',
  databaseUrl: process.env.DATABASE_URL || '',
  sqlitePath: process.env.SQLITE_PATH || path.join(process.cwd(), 'data', 'vhand.db'),
  quantUrl: process.env.QUANT_ENGINE_URL || process.env.QUANT_URL || 'http://127.0.0.1:8000',
  quantApiKey: process.env.QUANT_API_KEY || 'dev-quant-key',
  corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:5173',
  frontendDist: process.env.FRONTEND_DIST || '',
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
  if (process.env.POSTGRES_MIGRATION_PATH) return process.env.POSTGRES_MIGRATION_PATH;
  const candidates = [
    path.resolve(__dirname, '..', '..', 'supabase', 'migrations', '001_initial_schema.sql'),
    '/supabase/migrations/001_initial_schema.sql',
  ];
  return candidates.find((file) => fs.existsSync(file)) || candidates[0];
}

export function postgresEarlyAccessMigrationPath(): string {
  if (process.env.POSTGRES_EARLY_ACCESS_MIGRATION_PATH) return process.env.POSTGRES_EARLY_ACCESS_MIGRATION_PATH;
  const candidates = [
    path.resolve(__dirname, '..', '..', 'supabase', 'migrations', '002_early_access_waitlist.sql'),
    '/supabase/migrations/002_early_access_waitlist.sql',
  ];
  return candidates.find((file) => fs.existsSync(file)) || candidates[0];
}

export function earlyAccessModeEnabled(): boolean {
  return process.env.EARLY_ACCESS_MODE === 'true';
}

export function assertProductionSecrets(): void {
  if (process.env.NODE_ENV !== 'production') return;
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET === 'dev-only-change-me') {
    throw new Error('JWT_SECRET must be set to a non-default value in production');
  }
  if (!process.env.QUANT_API_KEY || process.env.QUANT_API_KEY === 'dev-quant-key') {
    throw new Error('QUANT_API_KEY must be set to a non-default value in production');
  }
}
