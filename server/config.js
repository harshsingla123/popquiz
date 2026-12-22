export const PORT = Number(process.env.PORT ?? 3001);
export const SERVER_ID = process.env.SERVER_ID ?? `server-${PORT}`;
export const REDIS_URL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6380';
export const QUESTION_MS = Number(process.env.QUESTION_MS ?? 15_000);
export const REVEAL_MS = Number(process.env.REVEAL_MS ?? 6_000);
/** Rooms delete themselves this long after the last change. */
export const ROOM_TTL_SECONDS = 2 * 60 * 60;
