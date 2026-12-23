import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';
import express from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import { IP_HEADER, PORT, SERVER_ID } from './config.js';
import { AppError } from './errors.js';
import { schedule, startGame, submitAnswer, unschedule } from './game.js';
import { startRefilling } from './questions.js';
import { createSubscriber, execAll, redis } from './redis.js';
import { authenticate, createRoom, joinRoom, loadRoom, viewFor } from './rooms.js';

const POSTS_PER_MINUTE = 20;
const HELLO_TIMEOUT_MS = 10_000;
const HEARTBEAT_MS = 30_000;

/** Rooms with players on this server: code -> { sockets, loading, stale } */
const rooms = new Map();

// Only the stack: redis errors also carry the command's arguments, which can include tokens.
const logError = (err) => console.error(err.stack);

function safeMessage(err) {
  if (err instanceof AppError) return err.message;
  logError(err);
  return 'Something went wrong';
}

// --- HTTP ---

async function limitPosts(req, res, next) {
  const ip = (IP_HEADER && req.get(IP_HEADER)) || req.ip;
  const key = `limit:${ip}:${Math.floor(Date.now() / 60_000)}`;
  const [count] = await execAll(redis.multi().incr(key).expire(key, 60));
  if (count > POSTS_PER_MINUTE) throw new AppError(429, 'Too many tries. Wait a minute and try again.');
  next();
}

export const app = express();
app.disable('x-powered-by');

app.get('/api/health', async (req, res) => {
  const up = redis.status === 'ready' && (await redis.ping().then(() => true, () => false));
  res.json({ ok: true, server: SERVER_ID, redis: up });
});

const post = [limitPosts, express.json({ limit: '2kb' })];

app.post('/api/rooms', post, async (req, res) => {
  const { name, category } = req.body ?? {};
  res.status(201).json(await createRoom({ name, category }));
});

app.post('/api/rooms/:code/players', post, async (req, res) => {
  const session = await joinRoom(req.params.code, { name: req.body?.name });
  res.status(201).json(session);
});

app.use(express.static(join(import.meta.dirname, '../web/dist')));

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  // Express's own 4xx errors: malformed JSON, body too large, bad URL encoding.
  if (!(err instanceof AppError) && err.status >= 400 && err.status < 500) {
    return res.status(err.status).json({ error: 'Invalid request' });
  }
  res.status(err instanceof AppError ? err.status : 500).json({ error: safeMessage(err) });
});

// --- Rooms ---

const send = (ws, message) => {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
};

function sendFatal(ws, message) {
  send(ws, { type: 'error', message, fatal: true });
  ws.close();
}

/** Reloads a room and sends it to its local players. One load at a time, so states go out in order. */
async function refresh(code) {
  const room = rooms.get(code);
  if (!room) return;
  room.stale = true;
  if (room.loading) return;
  room.loading = true;
  while (room.stale && rooms.get(code) === room) {
    room.stale = false;
    try {
      const data = await loadRoom(code);
      if (rooms.get(code) !== room) break; // everyone left while it loaded
      if (data) schedule(data);
      else unschedule(code);
      for (const ws of room.sockets) {
        if (data) send(ws, viewFor(data, ws.playerId));
        else sendFatal(ws, 'This room has closed');
      }
    } catch (err) {
      logError(err);
    }
  }
  room.loading = false;
}

const refreshAll = () => {
  for (const code of rooms.keys()) refresh(code);
};

function enterRoom(ws, code, playerId) {
  ws.code = code;
  ws.playerId = playerId;
  if (!rooms.has(code)) rooms.set(code, { sockets: new Set(), loading: false, stale: false });
  rooms.get(code).sockets.add(ws);
  refresh(code);
}

function leaveRoom(ws) {
  const room = rooms.get(ws.code);
  if (!room) return;
  room.sockets.delete(ws);
  if (room.sockets.size === 0) {
    rooms.delete(ws.code);
    unschedule(ws.code);
  }
}

// --- WebSocket ---

async function hello(ws, { code, playerId, token }) {
  if (ws.helloSeen) return;
  ws.helloSeen = true;
  const valid = [code, playerId, token].every((value) => typeof value === 'string');
  if (!valid || !(await authenticate(code, playerId, token))) {
    return sendFatal(ws, 'You are not in this room any more. Join again.');
  }
  if (ws.readyState !== WebSocket.OPEN) return; // it left while we checked
  clearTimeout(ws.helloTimer);
  enterRoom(ws, code, playerId);
}

async function handleMessage(ws, data) {
  let message;
  try {
    message = JSON.parse(data);
  } catch {
    throw new AppError(400, 'Invalid message');
  }
  if (message?.type === 'hello') return hello(ws, message);
  if (!ws.code) return;
  if (message?.type === 'start') return startGame(ws.code, ws.playerId);
  if (message?.type === 'answer') return submitAnswer(ws.code, ws.playerId, message.step, message.choice);
  throw new AppError(400, 'Unknown message');
}

function onConnection(ws) {
  ws.alive = true;
  ws.helloTimer = setTimeout(() => ws.close(), HELLO_TIMEOUT_MS);
  ws.on('pong', () => (ws.alive = true));
  ws.on('error', () => {}); // e.g. a message over maxPayload; ws closes the socket itself
  ws.on('close', () => {
    clearTimeout(ws.helloTimer);
    leaveRoom(ws);
  });
  ws.on('message', async (data) => {
    try {
      await handleMessage(ws, data);
    } catch (err) {
      send(ws, { type: 'error', message: safeMessage(err) });
      // A hello that failed on our side: close, so the client reconnects and says it again.
      if (ws.helloSeen && !ws.code) ws.close();
    }
  });
}

// --- Start and stop ---

/** Everything but listening, which Vercel does itself (api/server.js). */
export function createGameServer() {
  const server = createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 });
  wss.on('connection', onConnection);

  const subscriber = createSubscriber();
  subscriber.on('pmessage', (pattern, channel) => refresh(channel.slice('events:'.length)));
  // Runs on every (re)connect. Subscribing again is harmless, and waiting for it means no event
  // can slip in between the reload and the subscription.
  subscriber.on('ready', () => subscriber.psubscribe('events:*').then(refreshAll, logError));
  redis.on('ready', refreshAll); // loads that failed while redis was down

  const stopRefilling = startRefilling();
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) ws.terminate();
      ws.alive = false;
      ws.ping();
    }
  }, HEARTBEAT_MS);

  async function close() {
    clearInterval(heartbeat);
    stopRefilling();
    for (const ws of wss.clients) ws.terminate();
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
    subscriber.disconnect();
    redis.disconnect();
  }
  return { server, close };
}

export async function start(port = PORT) {
  const { server, close } = createGameServer();
  server.listen(port);
  await once(server, 'listening');
  return { port: server.address().port, close };
}

if (import.meta.filename === process.argv[1]) {
  const { port, close } = await start();
  console.log(`${SERVER_ID} listening on http://localhost:${port}`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => close().then(() => process.exit()));
}
