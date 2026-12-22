// Vercel's entry point: one function for the API and the WebSocket. The web app is served as static files.
import { app, createGameServer } from '../server/index.js';

app.set('trust proxy', true); // Vercel overwrites X-Forwarded-For, so req.ip is the real visitor

export default createGameServer().server;
