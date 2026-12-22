// The reason PopQuiz uses redis-ts: players of one room on two separate server processes.
import './setup.js';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import WebSocket from 'ws';

const PORTS = [3911, 3912];
const servers = [];

before(async () => {
  for (const port of PORTS) {
    servers.push(
      spawn(process.execPath, [path.resolve(import.meta.dirname, '../server/index.js')], {
        stdio: ['ignore', 'ignore', 'inherit'],
        // An unreachable question source: the game must run on the built-in questions.
        env: { ...process.env, PORT: port, SERVER_ID: `s${port}`, OPENTDB_URL: 'http://127.0.0.1:9' },
      }),
    );
  }
  for (const port of PORTS) {
    for (let i = 0; ; i++) {
      const up = await fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.ok, () => false);
      if (up) break;
      if (i > 60) throw new Error(`server ${port} did not start`);
      await sleep(150);
    }
  }
});
after(() => servers.forEach((s) => s.kill()));

async function post(port, url, body) {
  const res = await fetch(`http://127.0.0.1:${port}${url}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, 201);
  return res.json();
}

/** Connects one player who answers every question with `choice`, and records every state. */
function play(port, session, choice) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const player = { ws, states: [], send: (m) => ws.send(JSON.stringify(m)) };
  let answered = -1;
  ws.on('open', () => player.send({ type: 'hello', ...session }));
  ws.on('message', (data) => {
    const msg = JSON.parse(data);
    if (msg.type !== 'state') return;
    player.states.push(msg);
    if (msg.phase === 'question' && choice !== null && answered !== msg.step) {
      answered = msg.step;
      player.send({ type: 'answer', step: msg.step, choice });
    }
  });
  player.until = async (check, ms = 20_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) {
      const found = player.states.findLast(check);
      if (found) return found;
    }
    throw new Error(`timed out; last state: ${JSON.stringify(player.states.at(-1))}`);
  };
  return player;
}

test('a full game across two servers gives both players the same result', async () => {
  const host = await post(PORTS[0], '/api/rooms', { name: 'Asha', category: 'mixed' });
  const guest = await post(PORTS[1], `/api/rooms/${host.code}/players`, { name: 'Ravi' });
  const a = play(PORTS[0], host, 0);
  const b = play(PORTS[1], guest, 1);
  await Promise.all([a, b].map((p) => p.until((s) => s.players.length === 2)));
  a.send({ type: 'start' });

  const [endA, endB] = await Promise.all([a, b].map((p) => p.until((s) => s.phase === 'finished')));
  assert.notEqual(endA.server, endB.server);
  assert.deepEqual(endA.players, endB.players);

  // Scores equal the points shown at each reveal, so no step was counted twice.
  for (const p of [a, b]) {
    const reveals = new Map(p.states.filter((s) => s.phase === 'reveal').map((s) => [s.step, s]));
    assert.equal(reveals.size, 10);
    const sum = [...reveals.values()].reduce((n, s) => n + s.question.yourPoints, 0);
    assert.equal(p.states.at(-1).you.score, sum);
  }
  a.ws.close();
  b.ws.close();
});

test('the game goes on when one server is killed', async () => {
  const host = await post(PORTS[0], '/api/rooms', { name: 'Asha', category: 'anime' });
  const guest = await post(PORTS[1], `/api/rooms/${host.code}/players`, { name: 'Ravi' });
  const a = play(PORTS[0], host, null);
  const b = play(PORTS[1], guest, 2);
  a.ws.on('error', () => {});
  await b.until((s) => s.players.length === 2);
  await a.until((s) => s.players.length === 2);
  a.send({ type: 'start' });
  await b.until((s) => s.phase === 'question');
  servers[0].kill('SIGKILL');
  const end = await b.until((s) => s.phase === 'finished', 30_000);
  assert.equal(end.players.length, 2);
});
