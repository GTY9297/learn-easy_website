import { loadEnv, type Plugin } from 'vite';
import { createAIMiddleware } from './ai';

/**
 * Adds the same-origin AI route to `vite` (dev) and `vite preview`.
 * Server env comes from process.env (wins) merged over .env/.env.local values,
 * and is read per request — no secret is ever exposed through `import.meta.env`.
 */
export function driftpathAIPlugin(): Plugin {
  let fileEnv: Record<string, string> = {};
  return {
    name: 'driftpath-ai-route',
    configResolved(config) {
      fileEnv = loadEnv(config.mode, config.root, '');
    },
    configureServer(server) {
      server.middlewares.use(createAIMiddleware(() => ({ ...fileEnv, ...process.env })));
    },
    configurePreviewServer(server) {
      server.middlewares.use(createAIMiddleware(() => ({ ...fileEnv, ...process.env })));
    },
  };
}
