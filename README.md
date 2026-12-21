# vhand

vhand is an AI agent marketplace and portfolio manager for **paper trading** and **Robinhood Chain testnet**. Real-money automated execution is hard-disabled in source. Setting `REAL_MONEY_EXECUTION=true` is ignored.

The product mark is the supplied green check logo. It is stored unchanged at `frontend/public/logo.jpg` and `frontend/public/favicon.jpg`.

## Architecture

| Path | Role |
| --- | --- |
| `frontend/` | React, Vite, TypeScript, Tailwind, Framer Motion, Lightweight Charts |
| `backend/` | Express API, JWT auth, risk engine, paper execution, orchestrator, WebSocket |
| `quant-engine/` | FastAPI indicators, five strategy templates, backtests, declarative specs |
| `contracts/` | Foundry smart accounts, session keys, mock tokens, Chainlink adapter |
| `supabase/migrations/001_initial_schema.sql` | PostgreSQL schema, indexes, and row level security |
| `supabase/migrations/002_early_access_waitlist.sql` | Early access waitlist table with row level security |

Flow: market data → strategy proposal → deterministic risk checks → paper or testnet-simulated fill → portfolio update → execution log.

If `DATABASE_URL` is unset, the API uses SQLite at `backend/data/vhand.db`. PostgreSQL is used when `DATABASE_URL` is set. Private keys and seed phrases are never stored.

## Local setup

Requirements: Node 22, Python 3.12, and optionally Foundry.

```bash
python3 -m pip install -r quant-engine/requirements.txt
cd backend && npm install && cd ../frontend && npm install
```

Start the quant engine, then the API, then the web app:

```bash
cd quant-engine && python3 -m uvicorn app.main:app --host 127.0.0.1 --port 8000
cd backend && npm run dev
cd frontend && npm run dev
```

Open `http://localhost:5173`.

Sign-up and login use Connect Wallet only. The app discovers injected wallets with EIP-6963 and falls back to `window.ethereum`. A first successful signature creates the account, links the wallet, and opens a `$100,000` paper portfolio. Returning wallets sign in to the existing account.

Auth endpoints:

- `POST /api/auth/wallet/nonce` with `{ "address": "0x..." }`
- `POST /api/auth/wallet/verify` with `{ "address": "0x...", "signature": "0x...", "nonce": "..." }`

Email and password login are disabled. Demo marketplace rows may still be seeded when `SEED_DEMO=true`, but those accounts are not a product login path.

A unified preview can be served by the API after both builds:

```bash
cd frontend && npm run build
cd ../backend && npm run build && node dist/index.js
```

Then open `http://localhost:4000`. Start the quant engine first so marketplace backtests can be stored.

## Environment

See `.env.example`.

| Variable | Purpose |
| --- | --- |
| `JWT_SECRET` | Signs API sessions. Change it outside local development. |
| `DATABASE_URL` | Supabase Postgres URL. Empty means SQLite fallback. |
| `QUANT_URL` | Quant engine base URL. |
| `QUANT_API_KEY` | Shared internal key sent as `X-Quant-Api-Key`. |
| `SEED_DEMO` | `true` seeds the local demo workspace. |
| `EARLY_ACCESS_MODE` | `true` serves only the early access waitlist. Unset or `false` serves the full app. `/early-access` stays available either way. |
| `SENTRY_DSN` | Optional. The app runs without it. |
| `REAL_MONEY_EXECUTION` | Ignored. Live execution stays off. |

## Robinhood Chain

- Testnet chain ID `46630`, RPC `https://rpc.testnet.chain.robinhood.com`, explorer `https://explorer.testnet.chain.robinhood.com`, gas token ETH.
- Mainnet chain ID `4663`. Mainnet execution is disabled in this app.
- ERC-4337 EntryPoint v0.7: `0x0000000071727De22E5E9d8BAf0edAc6f37da032`.
- Testnet does not yet provide the mainnet Chainlink feeds or official stock tokens. Contracts include `MockERC20` and `MockAggregatorV3`. `ChainlinkPriceAdapter` checks availability, staleness, decimals, timestamps, and positive answers.

Deploy only to testnet:

```bash
cd contracts
forge test
forge script script/DeployTestnet.s.sol --rpc-url robinhood_testnet --broadcast
```

The deploy script reverts unless `block.chainid` is `46630`.

Session keys can trade within approved assets, targets, size, daily spend, allocation, leverage, and expiry. The owner can revoke a session immediately. Agents cannot withdraw ETH or tokens.

## Tests

```bash
cd backend && npm test
cd quant-engine && python3 -m pytest -q
cd contracts && forge test
cd frontend && npm run build
```

## Deploy

### Supabase

1. Create a project.
2. Run `supabase/migrations/001_initial_schema.sql` and `supabase/migrations/002_early_access_waitlist.sql` in the SQL editor.
3. Copy the Postgres connection string into the API `DATABASE_URL`.
4. The API uses a privileged database role. Row level security still protects the public Data API: anonymous and signed-in clients can read permitted rows and cannot write through those policies.

### Railway

The lowest-cost layout is two services. The API image builds the frontend and serves it, so a third frontend service is optional.

1. Quant service. Root directory `quant-engine`. Dockerfile `Dockerfile`. Health check `/health`. The process listens on `$PORT`.
   - Required: `QUANT_API_KEY`
   - Optional: `PORT` (Railway sets this)
2. API service. Root directory `/` (repository root). Dockerfile `backend/Dockerfile`. Health check `/health`. The process listens on `$PORT` and serves the UI.
   - Required: `DATABASE_URL`, `JWT_SECRET`, `QUANT_API_KEY`, `QUANT_ENGINE_URL`
   - Also accepted: `QUANT_URL` as an alias for `QUANT_ENGINE_URL`
   - Recommended: `CORS_ORIGIN` set to the public API origin, `NODE_ENV=production`
   - Optional: `SUPABASE_URL` (documentation only; the API connects with `DATABASE_URL`), `SEED_DEMO=true` on the first boot if the marketplace should be seeded, `EARLY_ACCESS_MODE=true` to show only the waitlist, `SENTRY_DSN`, `PORT`
3. Apply `supabase/migrations/001_initial_schema.sql` and `supabase/migrations/002_early_access_waitlist.sql` before or during the first API boot. If `users` is missing, the API applies the initial schema itself. If `early_access_waitlist` is missing, the API applies the waitlist migration itself.
4. Optional frontend service. Root directory `frontend`. Health check `/health`. Only needed if the UI is hosted separately.
   - Build-time: `VITE_API_URL` set to the public API origin
   - API `CORS_ORIGIN` must then include the frontend origin
5. Do not set a flag that tries to enable real-money execution. The API will ignore it.

`DATABASE_URL` must be the Supabase Postgres URI, including the database password. `SUPABASE_URL` alone is not a database connection string.

### Vercel

1. Set the project root to `frontend`.
2. Build command `npm run build`, output `dist`.
3. Proxy `/api`, `/health`, and `/ws` to the Railway API, or set the frontend to call that API origin.
4. `frontend/vercel.json` keeps client routes on `index.html`.

## Safety

- Paper trading is the default.
- Live order mode is rejected.
- The risk engine enforces loss, drawdown, size, exposure, leverage, concentration, frequency, stale prices, balances, emergency stop, and session revocation.
- Custom strategies are declarative JSON. The quant engine does not use `eval` or `exec`.
- Backtest, paper, and live figures are labeled separately. Marketplace ranks use backtests.
