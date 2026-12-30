import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { CardanoAddressError } from './cardano-address.js';
import {
  DariaGatewayClient,
  DariaUpstreamError,
  type MidnightNetwork,
} from './daria-client.js';
import {
  DARIA_PUBLIC_SPONSOR_CARDANO_ADDRESS,
  DARIA_PUBLIC_SPONSOR_DUST_ADDRESS,
  estimateDustYieldFromCnight,
} from './dust-math.js';

const MAX_BODY_BYTES = 16_384;

function parseNetworkParam(raw: string | null): MidnightNetwork {
  if (!raw || raw.toLowerCase() === 'mainnet') return 'mainnet';
  if (raw.toLowerCase() === 'preview') return 'preview';
  throw new Error('network query parameter must be "mainnet" or "preview"');
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.byteLength;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('Request body exceeds 16 KB limit'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new SyntaxError('Invalid JSON request body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: object, headOnly = false): void {
  const payload = Buffer.from(JSON.stringify(body, null, 2), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': payload.byteLength,
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'X-Powered-By': 'DARIA Midnight Public Gateway (https://night.dariait.com)',
  });
  res.end(headOnly ? undefined : payload);
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildLandingHtml(gatewayBaseUrl: string): string {
  const safeGatewayUrl = escapeHtml(gatewayBaseUrl);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Midnight cNIGHT → DUST Inspector API · Powered by DARIA</title>
  <style>
    :root { color-scheme: dark; font-family: ui-sans-serif, system-ui, sans-serif; background: #0a0d13; color: #e8ecf3; }
    body { max-width: 880px; margin: 0 auto; padding: 36px 20px 60px; line-height: 1.55; }
    a { color: #b7ee76; }
    .tag { display: inline-block; font-size: 11px; font-weight: 700; letter-spacing: .08em; color: #b7ee76; background: #1d2f24; border: 1px solid #355442; border-radius: 6px; padding: 3px 9px; }
    h1 { margin: 10px 0 8px; font-size: clamp(24px, 4vw, 34px); letter-spacing: -.03em; }
    .card { background: #121721; border: 1px solid #27303d; border-radius: 12px; padding: 20px; margin-top: 18px; }
    pre { background: #0c1018; border: 1px solid #27303d; border-radius: 8px; padding: 13px; overflow-x: auto; font-size: 12.5px; color: #d7f4ba; }
    code { font-family: ui-monospace, monospace; }
  </style>
</head>
<body>
  <span class="tag">OPEN-SOURCE REFERENCE API · POWERED BY DARIA</span>
  <h1>Midnight cNIGHT &rarr; DUST Readiness &amp; Delegation Inspector</h1>
  <p>Public REST API converting any Cardano Shelley address (<code>addr1…</code> or <code>stake1…</code>) into its live Midnight <code>DUST</code> generation status, capacity fill %, regeneration rate, and daily transaction sponsorship capacity — powered by <a href="${safeGatewayUrl}">${safeGatewayUrl}</a> (<code>/api/indexer</code> &amp; <code>/api/rpc</code>).</p>

  <div class="card">
    <strong>Quickstart Endpoints</strong>
    <pre><code># 1. Inspect any Cardano addr1... or stake1... address on Midnight Mainnet
curl -sS http://localhost:8787/v1/inspect/${DARIA_PUBLIC_SPONSOR_CARDANO_ADDRESS}

# 2. Estimate DUST regeneration &amp; sponsored txs/day for any cNIGHT balance
curl -sS "http://localhost:8787/v1/estimate?cnight=1000"

# 3. Live Midnight Mainnet Node + GraphQL v4 Indexer + DARIA Sponsor Pool health
curl -sS http://localhost:8787/v1/network</code></pre>
    <p>OpenAPI 3.1 specification: <a href="/openapi.json"><code>/openapi.json</code></a> · Upstream gateway &amp; Zero-DUST M2M settlement: <a href="${safeGatewayUrl}">${safeGatewayUrl}</a> · Public sponsor DUST pool: <code>${DARIA_PUBLIC_SPONSOR_DUST_ADDRESS}</code></p>
  </div>
</body>
</html>`;
}

function buildOpenApiSpec(gatewayBaseUrl: string) {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Midnight cNIGHT → DUST Readiness & Delegation Inspector API',
      version: '1.0.0',
      description: `Open-source Midnight Mainnet & Preview cNIGHT-to-DUST readiness, regeneration, and network health API powered by DARIA (${gatewayBaseUrl}).`,
      license: { name: 'MIT', identifier: 'MIT' },
    },
    paths: {
      '/v1/health': {
        get: { summary: 'Service liveness and configured upstream DARIA gateway URL' },
      },
      '/v1/network': {
        get: {
          summary: 'Combined Midnight Node RPC + GraphQL v4 Indexer + DARIA DUST Pool health',
          parameters: [
            {
              name: 'network',
              in: 'query',
              schema: { type: 'string', enum: ['mainnet', 'preview'], default: 'mainnet' },
            },
          ],
        },
      },
      '/v1/inspect/{address}': {
        get: {
          summary: 'Inspect Midnight DUST generation readiness for a Cardano addr1... or stake1... address',
          parameters: [
            {
              name: 'address',
              in: 'path',
              required: true,
              schema: { type: 'string' },
              description: 'Cardano Shelley base address (addr1...), stake address (stake1...), or 29-byte hex reward address',
            },
            {
              name: 'network',
              in: 'query',
              schema: { type: 'string', enum: ['mainnet', 'preview'], default: 'mainnet' },
            },
          ],
        },
      },
      '/v1/inspect': {
        post: {
          summary: 'Batch-inspect up to 20 Cardano addr1... / stake1... addresses in a single GraphQL v4 round-trip',
        },
      },
      '/v1/estimate': {
        get: {
          summary: 'Offline cNIGHT -> DUST regeneration rate & daily transaction capacity calculator',
          parameters: [
            { name: 'cnight', in: 'query', required: true, schema: { type: 'string' } },
            { name: 'txFeeDust', in: 'query', required: false, schema: { type: 'string', default: '0.35' } },
          ],
        },
      },
    },
  };
}

export function createInspectorServer(client = new DariaGatewayClient()) {
  return createServer((req, res) => {
    const method = req.method ?? 'GET';
    const isRead = method === 'GET' || method === 'HEAD';
    const isHead = method === 'HEAD';

    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '86400',
      });
      res.end();
      return;
    }

    const parsedUrl = new URL(req.url ?? '/', 'http://localhost');
    const cleanPath = parsedUrl.pathname.replace(/(?:\/|%20)+$/gi, '') || '/';

    void (async () => {
      try {
        if (isRead && cleanPath === '/') {
          const accept = (req.headers.accept ?? '').toLowerCase();
          if (accept.includes('text/html')) {
            const html = Buffer.from(buildLandingHtml(client.gatewayBaseUrl), 'utf8');
            res.writeHead(200, {
              'Content-Type': 'text/html; charset=utf-8',
              'Content-Length': html.byteLength,
            });
            res.end(isHead ? undefined : html);
            return;
          }
          sendJson(
            res,
            200,
            {
              service: 'midnight-dust-inspector',
              version: '1.0.0',
              poweredBy: client.gatewayBaseUrl,
              endpoints: [
                'GET /v1/health',
                'GET /v1/network?network=mainnet|preview',
                'GET /v1/inspect/{cardanoAddrOrStakeAddr}?network=mainnet|preview',
                'POST /v1/inspect',
                'GET /v1/estimate?cnight=1000&txFeeDust=0.35',
                'GET /openapi.json',
              ],
            },
            isHead,
          );
          return;
        }

        if (isRead && cleanPath === '/openapi.json') {
          sendJson(res, 200, buildOpenApiSpec(client.gatewayBaseUrl), isHead);
          return;
        }

        if (isRead && cleanPath === '/v1/health') {
          sendJson(
            res,
            200,
            {
              ok: true,
              service: 'midnight-dust-inspector',
              upstreamGateway: client.gatewayBaseUrl,
              asOf: new Date().toISOString(),
            },
            isHead,
          );
          return;
        }

        if (isRead && cleanPath === '/v1/network') {
          const network = parseNetworkParam(parsedUrl.searchParams.get('network'));
          const report = await client.getNetworkStatus(network);
          sendJson(res, 200, report, isHead);
          return;
        }

        if (isRead && cleanPath === '/v1/estimate') {
          const cnight = parsedUrl.searchParams.get('cnight') ?? '1000';
          const txFeeDust = parsedUrl.searchParams.get('txFeeDust') ?? '0.35';
          const estimate = estimateDustYieldFromCnight(cnight, txFeeDust);
          sendJson(
            res,
            200,
            {
              estimate,
              sponsorPoolInfo: {
                dariaGateway: client.gatewayBaseUrl,
                dariaSponsorDustAddress: DARIA_PUBLIC_SPONSOR_DUST_ADDRESS,
                note: 'Hold cNIGHT in your own Cardano wallet and designate DUST generation to mn_dust1... non-custodially in Lace.',
              },
            },
            isHead,
          );
          return;
        }

        if (isRead && cleanPath.startsWith('/v1/inspect/')) {
          const address = decodeURIComponent(cleanPath.slice('/v1/inspect/'.length));
          const network = parseNetworkParam(parsedUrl.searchParams.get('network'));
          const result = await client.inspectAddress(address, network);
          sendJson(res, 200, { poweredBy: client.gatewayBaseUrl, result }, isHead);
          return;
        }

        if (method === 'POST' && cleanPath === '/v1/inspect') {
          const body = await readJsonBody(req);
          if (
            typeof body !== 'object' ||
            body === null ||
            !('addresses' in body) ||
            !Array.isArray((body as { addresses: unknown }).addresses)
          ) {
            sendJson(res, 400, {
              error: 'JSON body must include an "addresses" array of Cardano addr1... or stake1... strings',
            });
            return;
          }
          const rec = body as { addresses: unknown[]; network?: unknown };
          if (!rec.addresses.every((a): a is string => typeof a === 'string')) {
            sendJson(res, 400, { error: 'Every entry in "addresses" must be a string' });
            return;
          }
          const network = parseNetworkParam(typeof rec.network === 'string' ? rec.network : null);
          const results = await client.inspectAddresses(rec.addresses, network);
          sendJson(res, 200, { poweredBy: client.gatewayBaseUrl, count: results.length, results });
          return;
        }

        sendJson(res, 404, { error: 'Not found' }, isHead);
      } catch (err) {
        if (err instanceof CardanoAddressError || err instanceof SyntaxError) {
          sendJson(res, 400, { error: err.message }, isHead);
          return;
        }
        if (err instanceof DariaUpstreamError) {
          sendJson(res, err.statusCode, { error: err.message, upstream: client.gatewayBaseUrl }, isHead);
          return;
        }
        const message = err instanceof Error ? err.message : 'Internal error';
        const isClientError =
          message.includes('Expected a non-negative') ||
          message.includes('Too many decimal') ||
          message.includes('network query parameter') ||
          message.includes('Maximum 20 addresses') ||
          message.includes('Provide at least 1') ||
          message.includes('must be greater than 0') ||
          message.includes('exceeds 16 KB');
        sendJson(res, isClientError ? 400 : 500, { error: message }, isHead);
      }
    })();
  });
}
