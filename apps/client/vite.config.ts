import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

const page = (f: string): string => resolve(import.meta.dirname, f);

/** The security headers in public/_headers (what the static host sends), for `vite preview`. */
function hostHeaders(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of readFileSync(page('public/_headers'), 'utf8').split('\n')) {
    const m = /^\s+([A-Za-z-]+):\s*(.+)$/.exec(line);
    if (m?.[1] && m[2] && m[1] !== 'Strict-Transport-Security') out[m[1]] = m[2].trim();
  }
  return out;
}

/**
 * Development only: receives clips from the in-game recorder (?capture, src/dev/capture.ts)
 * and saves them to data/captures/. Accepts uploads from this machine only, up to 400 MB.
 */
const captureUploads: Plugin = {
  name: 'dev-capture-uploads',
  apply: 'serve',
  configureServer(server) {
    server.middlewares.use('/__capture', (req, res) => {
      const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(
        req.socket.remoteAddress ?? '',
      );
      if (req.method !== 'POST' || !local) {
        res.statusCode = local ? 405 : 403;
        res.end();
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      req.on('data', (c: Buffer) => {
        size += c.length;
        if (size > 400e6) req.destroy();
        else chunks.push(c);
      });
      req.on('end', () => {
        const name = (new URL(req.url ?? '', 'http://x').searchParams.get('name') ?? 'clip')
          .replace(/[^a-z0-9_-]/gi, '_')
          .slice(0, 60);
        const dir = resolve(import.meta.dirname, '../../data/captures');
        mkdirSync(dir, { recursive: true });
        const type = req.headers['content-type'] ?? '';
        const timeline = new URL(req.url ?? '', 'http://x').searchParams.get('kind') === 'timeline';
        const ext = type.startsWith('video/mp4') ? 'mp4' : 'webm';
        // A timeline is saved next to its clip (same base name), a clip gets a time stamp.
        const file = timeline
          ? resolve(dir, `${name}.json`)
          : resolve(dir, `${name}-${Date.now()}.${ext}`);
        writeFileSync(file, Buffer.concat(chunks));
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ file }));
      });
    });
  },
};

export default defineConfig({
  plugins: [captureUploads],
  // `vite preview` serves the production build with the same headers as the real host,
  // so a content-policy problem shows up locally first.
  preview: { headers: hostHeaders() },
  server: {
    port: 5173,
    host: true,
    // Same-origin in development so the session cookie reaches the API and the socket.
    proxy: {
      '/api': 'http://localhost:8080',
      '/webhooks': 'http://localhost:8080',
      '/health': 'http://localhost:8080',
      // Game socket: uWebSockets.js on GAME_PORT (8081). Set GAME_TRANSPORT=ws to use 8080/ws instead.
      '/ws': { target: 'ws://localhost:8081', ws: true },
    },
  },
  build: {
    target: 'es2022',
    sourcemap: true,
    // The game plus the public trust pages. Hosts serve /fees from fees.html (clean URLs).
    rollupOptions: {
      input: {
        main: page('index.html'),
        fees: page('fees.html'),
        fairPlay: page('fair-play.html'),
        status: page('status.html'),
        notFound: page('404.html'),
      },
    },
  },
});
