// The Vercel entry point. Vercel serves the first of index.ts, app.ts and server.ts (in
// that order, under src/) that imports fastify; this file has to come first because
// app.ts only exports a builder. server.ts boots the app and calls listen(), which
// Vercel takes over.
import type {} from 'fastify';
import './server.js';
