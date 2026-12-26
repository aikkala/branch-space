import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { BUILD_INFO, pageBuildInfo } from './server/pageBuild.js';

const api = `http://127.0.0.1:${process.env.PORT || 3001}`;
const appDir = path.dirname(fileURLToPath(import.meta.url));

// A build notes what it was built from in dist/build-info.json, and the page knows its own build (__PAGE_BUILD__):
// the server builds a page older than the app again when it starts, and open pages reload after an update (see
// server/pageBuild.js and web/src/pageVersion.js). The dev server's page has no build (null).
export default defineConfig(async ({ command }) => {
  const info = command === 'build' ? await pageBuildInfo(appDir) : null;
  const buildInfo = {
    name: 'branch-space-build-info',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: BUILD_INFO, source: `${JSON.stringify(info, null, 2)}\n` });
    },
  };
  return {
    root: 'web',
    plugins: [react(), ...(info ? [buildInfo] : [])],
    define: { __PAGE_BUILD__: JSON.stringify(info?.id ?? null) },
    build: { outDir: '../dist', emptyOutDir: true },
    server: {
      port: 5173,
      proxy: {
        '/api': api,
        '/ws': { target: api.replace('http', 'ws'), ws: true },
      },
    },
  };
});
