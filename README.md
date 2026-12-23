# PopQuiz

A live multiplayer quiz about movies, series and anime. One person makes a room, friends join with a
4-character code, and everyone races through the same 10 questions. All shared state lives in
[redis-ts](https://github.com/harshsingla123/redis-ts), a Redis-compatible server written from scratch.

## Run it

Needs Node 22.12 or newer, and redis-ts in the folder next to this one (`../redis`, or set `REDIS_TS_DIR`)
with `npm install` and `npm run build` done there.

```
npm install
npm run dev
```

This starts redis-ts and two PopQuiz servers. Open http://localhost:3001 and http://localhost:3002: rooms are
shared between them. The terminal also prints the address for phones on the same Wi-Fi.

`npm test` runs every test, each file with its own redis-ts.

## Hosting

Live at https://popquiz-production-b0c827fc.up.railway.app, on Railway: one service runs redis-ts and one runs PopQuiz.
redis-ts has no public address; PopQuiz reaches it over Railway's private network. Keep redis-ts at one copy, because
the data is in its memory. Settings of the PopQuiz service:

| Variable | Value |
|---|---|
| `REDIS_URL` | `redis://redis-ts.railway.internal:6380` |
| `IP_HEADER` | `x-real-ip`, so the rate limit counts each visitor |

To deploy this folder: `railway up --service popquiz`.

https://popquiz-rho.vercel.app forwards there. Without the `redirects` in `vercel.json` it would run PopQuiz on Vercel
(`api/server.js`) with the hosted Redis in its own `REDIS_URL`, as redis-ts can't run on Vercel.

## Why it needs Redis

Players of one room can be on different servers, so scores and messages can't live in one server's memory.

| Job | Commands |
|---|---|
| Rooms and players | `HSET`, `HGETALL`, `EXPIRE` |
| Telling every server that a room changed | `PUBLISH`, `PSUBSCRIBE` |
| One answer per player | `SET ... NX EX` |
| Leaderboard | `ZADD`, `ZRANGE ... WITHSCORES` |
| Only one server moves the game on; another takes over if it dies | `SET ... NX EX` |
| Giving points and changing phase together | `MULTI`, `EXEC` |
| Stock of questions, because the source allows one request per 5 seconds | `RPUSH`, `LPOP`, `SADD` |
| Limiting how fast rooms are made and joined | `INCR`, `EXPIRE` |

[docs/SPEC.md](docs/SPEC.md) describes the data, modules and messages.

## Known limits

- If a player leaves mid-game, the others wait out the full 15 seconds on each question.
- Restarting redis-ts ends all games, since `npm run dev` keeps data in memory only.
- redis-ts has no password. The start script opens it to this computer only; keep it that way.
- Servers on different machines need clocks that agree, because deadlines are clock times.

## Credits

Questions come from [Open Trivia DB](https://opentdb.com) ([CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)),
with 60 built-in ones for when it can't be reached.
