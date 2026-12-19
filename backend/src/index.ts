import http from 'node:http';
import { WebSocketServer } from 'ws';
import jwt from 'jsonwebtoken';
import { createApp } from './app';
import { assertProductionSecrets, assertRealMoneyDisabled, config } from './config';
import { getDb } from './db';
import { addSocket } from './hub';
import { runOrchestrator } from './orchestrator';
import { seedIfEmpty } from './seed';
import { matchOpenOrders } from './trading';

async function main() {
  assertRealMoneyDisabled();
  assertProductionSecrets();
  await getDb();
  const app = createApp();
  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });
  wss.on('connection', (socket, request) => {
    try {
      const url = new URL(request.url || '', 'http://localhost');
      const token = url.searchParams.get('token') || '';
      const payload = jwt.verify(token, config.jwtSecret) as unknown as { sub: number };
      addSocket(Number(payload.sub), socket);
      socket.send(JSON.stringify({ type: 'hello', payload: { realMoney: false } }));
    } catch {
      socket.close();
    }
  });

  server.listen(config.port, '0.0.0.0', () => {
    console.log(`Vireo backend listening on ${config.port}. Real-money execution is disabled.`);
  });

  seedIfEmpty()
    .then((result) => console.log('seed', result))
    .catch((error) => console.error('seed failed', error));

  setInterval(() => {
    matchOpenOrders()
      .then(() => runOrchestrator())
      .catch((error) => console.error('orchestrator', error));
  }, config.orchestratorMs);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
