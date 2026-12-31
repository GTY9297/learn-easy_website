import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { driftpathAIPlugin } from './server/vite-plugin-ai';

// Absolute base so deep links (/app, /timeline, /settings) load their assets on refresh.
// Vercel and Netlify rewrites serve index.html for every route.
export default defineConfig({
  base: '/',
  // No provider secrets are exposed to client code. AI calls go through the
  // same-origin server route added by driftpathAIPlugin (dev + preview).
  envPrefix: ['DRIFTPATH_PUBLIC_'],
  plugins: [react(), driftpathAIPlugin()],
  build: {
    outDir: 'dist',
    sourcemap: false,
    target: 'es2020',
  },
  test: {
    include: ['src/**/*.test.ts', 'server/**/*.test.ts'],
    environment: 'node',
  },
});
