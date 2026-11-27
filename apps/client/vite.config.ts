import { defineConfig } from 'vite';

export default defineConfig({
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
  build: { target: 'es2022', sourcemap: true },
});
