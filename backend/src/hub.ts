import type { WebSocket } from 'ws';

const sockets = new Map<number, Set<WebSocket>>();

export function addSocket(userId: number, socket: WebSocket) {
  const set = sockets.get(userId) || new Set<WebSocket>();
  set.add(socket);
  sockets.set(userId, set);
  socket.on('close', () => {
    set.delete(socket);
  });
}

export function broadcast(userId: number, message: unknown) {
  const set = sockets.get(userId);
  if (!set) return;
  const payload = JSON.stringify(message);
  for (const socket of set) {
    if (socket.readyState === socket.OPEN) socket.send(payload);
  }
}
