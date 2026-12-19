# vhand completion checklist

## Brand and interface
- [x] Original logo copied to `frontend/public/logo.jpg` and `frontend/public/favicon.jpg`
- [x] Brand color `#11A046` with light fintech layout
- [x] Desktop sidebar and mobile navigation
- [x] Landing, dashboard, marketplace, agent profile, studio, my agents
- [x] Portfolios, portfolio details, terminal, backtests, history
- [x] Notifications, wallet, account, subscriptions, developer, documentation

## Backend
- [x] Wallet-only JWT login with nonce and signature verification, RBAC
- [x] Zod validation, rate limits, idempotency keys, audit logs
- [x] Risk engine for loss, drawdown, size, exposure, leverage, concentration, frequency, stale prices, balances, halt, and session revocation
- [x] Paper execution for spot, tokenized stocks, and perps
- [x] Real-money execution hard-disabled
- [x] SQLite fallback and Postgres migration path
- [x] WebSocket activity stream
- [x] `/health` and `/health/ready`

## Quant engine
- [x] Indicators, five built-in templates, declarative custom specs
- [x] Anti-look-ahead backtests with train, validation, and out-of-sample splits
- [x] Bundled history and offline fallback
- [x] Internal API key and `/health`

## Data and contracts
- [x] 28 required tables plus supporting auth, idempotency, and billing tables
- [x] RLS policies; no private-key storage
- [x] ERC-4337-style session keys, withdrawal block, mock tokens, price adapter
- [x] Foundry tests for session limits, expiry, revocation, and stale oracles

## Verification
- [x] Frontend typecheck and production build
- [x] Backend unit and integration tests
- [x] Quant pytest suite
- [x] Foundry test suite
- [x] Full-stack health checks and browser pass recorded after the preview is started
