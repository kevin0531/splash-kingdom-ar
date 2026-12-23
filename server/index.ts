import http from 'node:http';
import { attachSplashMultiplayer } from './roomEngine.ts';

const PORT = Number(process.env.PORT || 8787);

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (apiHandler.handleApi(req, res)) return;
  res.writeHead(404);
  res.end('Not Found');
});

const apiHandler = attachSplashMultiplayer(server);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[Splash Kingdom Server] Listening on http://0.0.0.0:${PORT} (ws path /ws)`);
});
