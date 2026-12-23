import http from 'node:http';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { attachSplashMultiplayer } from './server/roomEngine.ts';

const useHttps = process.env.VITE_HTTPS === 'true';

function splashMultiplayerPlugin(): Plugin {
  return {
    name: 'splash-multiplayer-ws',
    configureServer(server) {
      if (!server.httpServer) return;
      const { handleApi } = attachSplashMultiplayer(server.httpServer as http.Server);
      server.middlewares.use((req, res, next) => {
        if (handleApi(req, res)) return;
        next();
      });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: useHttps
    ? [react(), basicSsl(), splashMultiplayerPlugin()]
    : [react(), splashMultiplayerPlugin()],
  server: {
    port: 5173,
    host: true,
  },
  build: {
    target: 'es2022',
    rollupOptions: {
      output: {
        manualChunks: {
          react: ['react', 'react-dom'],
          peerjs: ['peerjs'],
        },
      },
    },
  },
});
