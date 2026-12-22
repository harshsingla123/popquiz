# PopQuiz spec

A live quiz about movies, series and anime. A host makes a room, friends join with a 4-character code,
everybody gets the same 10 questions. The host plays too. All shared state lives in **redis-ts**, so two
app servers can serve players of the same room.

## Files that already exist (use, don't edit)
`package.json`, `shared/constants.js`, `server/config.js`, `server/errors.js`, `server/redis.js` (client, `keys`,
`execAll`, `publishRoom`), `scripts/redis.mjs`, `test/setup.js`, `web/index.html`, `web/vite.config.js`,
`web/src/main.jsx`, `web/src/base.css` (design tokens and shared classes).

## redis-ts limits
Only these commands exist: PING GET SET(NX XX EX PX) INCR DEL EXISTS EXPIRE PEXPIRE TTL PTTL PERSIST LPUSH RPUSH
LPOP RPOP(count) LLEN LRANGE HSET HGET HDEL HGETALL HLEN HEXISTS SADD SREM SMEMBERS SISMEMBER SCARD ZADD(no options)
ZINCRBY ZREM ZSCORE ZCARD ZRANK ZRANGE(WITHSCORES only, ascending) ZRANGEBYSCORE MULTI EXEC WATCH PUBLISH SUBSCRIBE
PSUBSCRIBE INFO DBSIZE. **No** EVAL, MGET, KEYS, SCAN, SELECT, HSETNX, HINCRBY, LINDEX, ZREVRANGE, QUIT (use
`disconnect()`). Use `redis.pipeline()` for many reads. Never WATCH on the shared client.

## Room data
`keys.room(code)` hash: `category`, `hostId`, `phase` (`lobby` | `question` | `reveal` | `finished`), `step`
(integer, +1 on every phase change, never reset), `index` (0-based question), `total`, `deadline` (epoch ms when this
phase ends, 0 if none). Every room key gets `ROOM_TTL_SECONDS`, renewed on each phase change.
Points are only given at reveal, so scores never leak who was right early.

## Server modules (ES modules, plain JS)
**`server/questions.js`**
- `pickQuestions(category, count)` -> array of `{ text, choices: string[4], correct: 0-3, difficulty, category }`, choices
  shuffled, no duplicates. `mixed` draws from all three.
- `startRefilling()` -> fetches Open Trivia DB in the background, returns a stop function.
**`server/fallbackQuestions.js`**: `export default [{ category, difficulty, text, correct, wrong: [3 strings] }]`
**`server/rooms.js`**
- `createRoom({ name, category })`, `joinRoom(code, { name })` -> `{ code, playerId, token }`; throw `AppError`.
- `authenticate(code, playerId, token)` -> boolean
- `loadRoom(code)` -> `null` or `{ code, category, hostId, phase, step, index, total, deadline, players: [{ id, name, score }]
  (highest score first, ties by name), question (as from pickQuestions) | null, answers: { [playerId]: { choice, at } },
  points: { [playerId]: number } }`. `question` is the one at `index` in phases question and reveal, otherwise null.
  In reveal, `answers` belong to the question that was just asked: they are stored under `step - 1`; `points` under `step - 1` too.
- `viewFor(room, playerId)` -> the `state` message below. Pure. Must not leak tokens, other players' choices, or
  (outside reveal) the correct answer.
**`server/game.js`**
- `startGame(code, playerId)`: host only, from `lobby` or `finished`. Picks questions, resets scores to 0, goes to `question`.
- `submitAnswer(code, playerId, step, choice)`: one answer only, via `SET keys.answer NX EX`, value `choice:Date.now()`.
  Rejected (AppError) if the phase/step is not current, the deadline passed, or choice isn't an integer 0-3. When every
  player has answered, advances at once.
- `advance(code, step)`: moves on from `step` if it is still current. Exactly one server does it: `SET keys.claim NX EX 5`.
  question -> reveal (gives points, all in one MULTI), reveal -> next question or finished.
- `schedule(room)`: sets this process's timer for `room.deadline` (question gets 300 ms extra grace), then calls
  `advance`. Same step again = no-op; new step replaces the timer. If still on that step 6 s later (the claiming server died),
  tries again. `unschedule(code)` clears it.
- `scoreFor(answeredAt, deadline)`: a right answer earns 500 plus up to 500 for speed; integer.
- startGame, submitAnswer and advance call `publishRoom(code)` after a change.
**`server/index.js`**: Express + `ws`.
- `POST /api/rooms` `{ name, category }` -> 201 `{ code, playerId, token }`; `POST /api/rooms/:code/players` `{ name }` -> 201 same.
  Errors: `{ error: "message" }` with the AppError status; anything else is logged and answered 500 "Something went wrong".
- Both POSTs limited to 20 per minute per IP with INCR + EXPIRE in one MULTI -> 429.
- `GET /api/health` -> `{ ok, server: SERVER_ID, redis: boolean }`. Serves `web/dist` if built.
- WebSocket at `/ws`. PSUBSCRIBE `events:*`; on an event, `loadRoom` once, `schedule(room)`, and send each local socket of
  that room its own `viewFor`. When a room's last local socket closes, `unschedule`.

## WebSocket messages (JSON)
Client -> server: first `{ type: "hello", code, playerId, token }`, then `{ type: "start" }`,
`{ type: "answer", step, choice }`.
Server -> client:
- `{ type: "error", message, fatal?: true }` (fatal: bad login or room gone; the socket is then closed)
- `state`, sent after hello and on every change:
```js
{ type: "state", now, server, code, category, phase, step, deadline,   // now: server clock in ms
  you: { id, name, score, rank /* 1-based */, isHost },
  players: [{ id, name, score, isHost, answered /* boolean */ }],       // highest score first
  question: null | { number /* 1-based */, total, text, choices, difficulty, yourChoice /* 0-3 | null */,
                     correct /* 0-3, only in reveal, else null */, yourPoints /* only in reveal, else null */ } }
```

## Web app (React 19, plain CSS, no new packages)
- `web/src/api.js`: `createRoom({ name, category })`, `joinRoom(code, { name })`; throw Error with the server's message.
- `web/src/useRoom.js`: `useRoom(session)` -> `{ state, error, connected, clockOffset, start(), answer(choice) }`.
  Reconnects after drops with backoff and sends hello again. `clockOffset` = server now - Date.now().
- `web/src/App.jsx`: keeps the session `{ code, playerId, token }` in sessionStorage, so a refresh rejoins. Room link: `/?room=ABCD`.
  Shows by phase: no session -> Home, lobby -> Lobby, question -> Question, reveal -> Reveal, finished -> Final.
- Screens in `web/src/screens/`, each a default export with its own CSS file (`Home.jsx` + `Home.css`), class names prefixed with the
  screen name (`home-`, `lobby-`, `question-`, `reveal-`, `final-`). App renders `<main class="page"><div class="column">` around them.
  - `Home({ initialCode, onEnter(session) })`
  - `Lobby({ state, start, leave })`
  - `Question({ state, answer, clockOffset })`
  - `Reveal({ state })`
  - `Final({ state, start, leave })`
  - `web/src/Leaderboard.jsx` `Leaderboard({ players, youId, limit })`, shared by Reveal and Final (`leaderboard-` prefix).

## Look and words
A popcorn box: marigold page, tomato-red stripes, white cards. Use the tokens in base.css; no gradients, glows, emoji,
uppercase tracked labels or purple. Phone first (360 px wide), fine on a laptop. Real buttons and labels, visible focus, status
changes announced with `aria-live`, never colour alone for right or wrong. Short, plain, sentence-case text.
