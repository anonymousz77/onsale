// The Vercel entry point. Vercel's Fastify detection serves a file under src/ named
// index, app or server that imports fastify; this must be the only one, because the CLI
// and the remote builder pick among several in different orders. server.ts boots the
// app and calls listen(), which Vercel takes over.
import type {} from 'fastify';
import './server.js';
