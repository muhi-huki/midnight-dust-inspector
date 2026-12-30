import { DariaGatewayClient } from './daria-client.js';
import { createInspectorServer } from './server.js';

const host = process.env.HOST?.trim() || '0.0.0.0';
const port = Number(process.env.PORT || '8787');
const cacheTtlMs = Number(process.env.CACHE_TTL_MS || '10000');

if (!Number.isInteger(port) || port <= 0 || port > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535');
}

const client = new DariaGatewayClient({
  gatewayBaseUrl: process.env.DARIA_GATEWAY_URL || 'https://night.dariait.com',
  apiToken: process.env.DARIA_API_TOKEN,
  cacheTtlMs: Number.isFinite(cacheTtlMs) && cacheTtlMs >= 0 ? cacheTtlMs : 10_000,
});

const server = createInspectorServer(client);

server.listen(port, host, () => {
  console.log(
    `midnight-dust-inspector listening on http://${host}:${port} (upstream: ${client.gatewayBaseUrl})`,
  );
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.once(sig, () => {
    server.close(() => process.exit(0));
  });
}
