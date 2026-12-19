import { PageHeader } from '../components/ui';

const SECTIONS = [
  {
    title: 'Architecture',
    body: 'The React app talks to the Express API. The API calls the FastAPI quant engine with an internal key. Paper fills update portfolios. Foundry contracts define session-key smart accounts for Robinhood Chain testnet.',
  },
  {
    title: 'Strategy interface',
    body: 'Built-in templates are momentum, mean reversion, trend following, portfolio rebalancing, and correlation hedging. Custom strategies are JSON specs with indicators, entry rules, and exit rules. The evaluator does not run eval or exec.',
  },
  {
    title: 'Session-key security',
    body: 'A session key may trade only approved assets and targets, within max trade size, daily spend, allocation, leverage, and expiry. The owner can revoke it immediately. Withdrawals and token transfers stay owner-only.',
  },
  {
    title: 'Robinhood Chain testnet',
    body: 'Chain ID 46630. RPC https://rpc.testnet.chain.robinhood.com. Explorer https://explorer.testnet.chain.robinhood.com. Gas token ETH. EntryPoint v0.7 is 0x0000000071727De22E5E9d8BAf0edAc6f37da032. Testnet does not yet list the mainnet Chainlink feeds or official stock tokens, so the contracts include mock tokens and mock aggregators.',
  },
  {
    title: 'API reference',
    body: 'GET /health, GET /health/ready, POST /api/auth/wallet/nonce, POST /api/auth/wallet/verify, GET /api/marketplace, POST /api/agents, POST /api/agents/:id/deploy, POST /api/orders, POST /api/backtests, POST /api/account/emergency-stop. Send Authorization: Bearer <token>. Order writes accept Idempotency-Key. Email and password login are disabled.',
  },
];

export function DocsPage() {
  return (
    <div>
      <PageHeader title="Documentation" subtitle="How the paper-trading platform is put together." />
      <div className="space-y-4">
        {SECTIONS.map((section) => (
          <section key={section.title} className="card">
            <h2 className="font-semibold">{section.title}</h2>
            <p className="mt-2 text-sm leading-6 text-mute">{section.body}</p>
          </section>
        ))}
      </div>
    </div>
  );
}
