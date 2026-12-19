import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    env: {
      SQLITE_PATH: '/tmp/vireo-backend-test.db',
      SEED_DEMO: 'false',
      JWT_SECRET: 'test-secret',
      NODE_ENV: 'test',
      QUANT_URL: 'http://127.0.0.1:18000',
    },
    fileParallelism: false,
  },
});
