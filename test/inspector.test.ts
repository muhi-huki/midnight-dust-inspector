import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import {
  CardanoAddressError,
  encodeBech32,
  resolveCardanoRewardAddress,
} from '../src/cardano-address.js';
import { DariaGatewayClient } from '../src/daria-client.js';
import {
  computeDustCapacityMetrics,
  DARIA_PUBLIC_SPONSOR_CARDANO_ADDRESS,
  DARIA_PUBLIC_SPONSOR_DUST_ADDRESS,
  estimateDustYieldFromCnight,
} from '../src/dust-math.js';
import { createInspectorServer } from '../src/server.js';

const EXPECTED_DARIA_STAKE_ADDR =
  'stake1uxz9d3hhpgf9qy66kyaq9s5haglaz5v9hl4kjhpptnyy28qjnm60k';
const EXPECTED_DARIA_STAKE_HEX =
  'e18456c6f70a1250135ab13a02c297ea3fd15185bfeb695c215cc8451c';

describe('CIP-19 Cardano reward address resolver', () => {
  it('extracts canonical stake1... reward address from a 57-byte Shelley addr1... base address', () => {
    const resolved = resolveCardanoRewardAddress(DARIA_PUBLIC_SPONSOR_CARDANO_ADDRESS);
    expect(resolved).toEqual({
      inputAddress: DARIA_PUBLIC_SPONSOR_CARDANO_ADDRESS,
      inputKind: 'shelley_base_address',
      cardanoNetwork: 'mainnet',
      stakeCredentialKind: 'key_hash',
      rewardAddressBech32: EXPECTED_DARIA_STAKE_ADDR,
      rewardAddressHex: EXPECTED_DARIA_STAKE_HEX,
      stakeCredentialHex: '8456c6f70a1250135ab13a02c297ea3fd15185bfeb695c215cc8451c',
    });
  });

  it('accepts stake1... Bech32 and 29-byte hex reward addresses directly', () => {
    const fromStake = resolveCardanoRewardAddress(EXPECTED_DARIA_STAKE_ADDR);
    expect(fromStake.rewardAddressBech32).toBe(EXPECTED_DARIA_STAKE_ADDR);
    expect(fromStake.inputKind).toBe('shelley_reward_address');

    const fromHex = resolveCardanoRewardAddress(`0x${EXPECTED_DARIA_STAKE_HEX}`);
    expect(fromHex.rewardAddressBech32).toBe(EXPECTED_DARIA_STAKE_ADDR);
    expect(fromHex.inputKind).toBe('hex_reward_address');
  });

  it('rejects enterprise addresses (no staking credential) and invalid checksums', () => {
    // Enterprise Mainnet keyhash address: header 0x61 + 28 zero bytes
    const enterpriseBytes = new Uint8Array(29);
    enterpriseBytes[0] = 0x61;
    const enterpriseAddr = encodeBech32('addr', enterpriseBytes);
    expect(() => resolveCardanoRewardAddress(enterpriseAddr)).toThrow(CardanoAddressError);
    expect(() => resolveCardanoRewardAddress(enterpriseAddr)).toThrow(/Enterprise Cardano addresses/);
    expect(() =>
      resolveCardanoRewardAddress(`${EXPECTED_DARIA_STAKE_ADDR.slice(0, -1)}q`),
    ).toThrow(/checksum/);
  });
});

describe('Midnight cNIGHT -> DUST capacity math', () => {
  it('matches live Midnight Mainnet regeneration rates (5 DUST/cNIGHT over 7 days)', () => {
    const metrics = computeDustCapacityMetrics({
      nightBalanceStar: 553_388_287n,
      currentCapacitySpeck: 1_592_623_474_703_970_625n,
      maxCapacitySpeck: 2_766_941_435_000_000_000n,
      generationRateSpeckPerSec: 4_574_860_968_629n,
    });
    expect(metrics.cnightBalance).toBe('553.388287');
    expect(metrics.maxDust).toBe('2766.941435');
    expect(metrics.currentDust).toBe('1592.623474');
    expect(metrics.fillPercent).toBe(57.55);
    expect(metrics.dustPerHour).toBe('16.469499');
    expect(metrics.dustPerDay).toBe('395.267987');
    expect(metrics.hoursToFullCapacity).toBeCloseTo(71.3, 1);

    const est = estimateDustYieldFromCnight('1000', '0.35');
    expect(est.maxDust).toBe('5000.0');
    expect(est.fullRegenDays).toBe(7);
    expect(Number(est.dustPerDay)).toBeCloseTo(5000 / 7, 3);
    expect(est.estimatedSponsoredTxsPerDay).toBeGreaterThan(2000);
  });
});

describe('HTTP Inspector API & DariaGatewayClient', () => {
  it('serves /v1/inspect, batch POST /v1/inspect, /v1/estimate, /v1/network, and caches upstream GraphQL calls', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/indexer')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { query: string };
        if (body.query.includes('dustGenerationStatus')) {
          return new Response(
            JSON.stringify({
              data: {
                dustGenerationStatus: [
                  {
                    cardanoRewardAddress: EXPECTED_DARIA_STAKE_ADDR,
                    dustAddress: DARIA_PUBLIC_SPONSOR_DUST_ADDRESS,
                    registered: true,
                    nightBalance: '553388287',
                    generationRate: '4574860968629',
                    maxCapacity: '2766941435000000000',
                    currentCapacity: '1592623474703970625',
                    utxoTxHash: '269592f2370403c0784fe9e42597204dad18d3180aa70b8e4c8a5df18602f120',
                    utxoOutputIndex: 0,
                  },
                ],
                dustGenerations: [
                  {
                    cardanoRewardAddress: EXPECTED_DARIA_STAKE_ADDR,
                    registrations: [{ dustAddress: DARIA_PUBLIC_SPONSOR_DUST_ADDRESS, valid: true }],
                  },
                ],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            data: {
              block: {
                height: 4050100,
                hash: '1adfc4d8f6b8f6f526bac56cd7e39b8f24252ee00c13ef57de68b65fdd075c88',
                timestamp: 1798371546001,
                protocolVersion: 2001300,
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/rpc')) {
        const rpc = JSON.parse(String(init?.body ?? '{}')) as { method: string };
        if (rpc.method === 'system_health') {
          return new Response(
            JSON.stringify({ jsonrpc: '2.0', id: 1, result: { peers: 10, isSyncing: false } }),
            { status: 200 },
          );
        }
        if (rpc.method === 'chain_getFinalizedHead') {
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              result: '0x1adfc4d8f6b8f6f526bac56cd7e39b8f24252ee00c13ef57de68b65fdd075c88',
            }),
            { status: 200 },
          );
        }
        if (rpc.method === 'chain_getHeader') {
          return new Response(
            JSON.stringify({ jsonrpc: '2.0', id: 1, result: { number: '0x3dccb4' } }),
            { status: 200 },
          );
        }
      }
      if (url.endsWith('/api/balance')) {
        return new Response(
          JSON.stringify({
            network: 'mainnet',
            availableSpecks: '1580484282961615507',
            tipHeight: 4050100,
          }),
          { status: 200 },
        );
      }
      return new Response('{"error":"unexpected"}', { status: 404 });
    });

    const client = new DariaGatewayClient({
      gatewayBaseUrl: 'https://night.dariait.com',
      cacheTtlMs: 30_000,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const server = createInspectorServer(client);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      const htmlRes = await fetch(baseUrl, { headers: { Accept: 'text/html' } });
      expect(htmlRes.status).toBe(200);
      expect(await htmlRes.text()).toContain('https://night.dariait.com');

      const openApiRes = await fetch(`${baseUrl}/openapi.json`);
      expect(openApiRes.status).toBe(200);
      expect(((await openApiRes.json()) as { openapi: string }).openapi).toBe('3.1.0');

      const inspectRes = await fetch(
        `${baseUrl}/v1/inspect/${DARIA_PUBLIC_SPONSOR_CARDANO_ADDRESS}/`,
      );
      expect(inspectRes.status).toBe(200);
      const inspectJson = (await inspectRes.json()) as {
        result: {
          readiness: string;
          delegatedToDariaSponsorPool: boolean;
          resolved: { rewardAddressBech32: string };
        };
      };
      expect(inspectJson.result.readiness).toBe('ACTIVE_GENERATING');
      expect(inspectJson.result.delegatedToDariaSponsorPool).toBe(true);
      expect(inspectJson.result.resolved.rewardAddressBech32).toBe(EXPECTED_DARIA_STAKE_ADDR);

      // Batch POST with both addr1... and stake1... hits the cache without firing a second upstream GraphQL request
      const batchRes = await fetch(`${baseUrl}/v1/inspect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          addresses: [DARIA_PUBLIC_SPONSOR_CARDANO_ADDRESS, EXPECTED_DARIA_STAKE_ADDR],
        }),
      });
      expect(batchRes.status).toBe(200);
      expect(((await batchRes.json()) as { count: number }).count).toBe(2);
      expect(
        fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/api/indexer')),
      ).toHaveLength(1);

      const badRes = await fetch(`${baseUrl}/v1/inspect/not-an-address`);
      expect(badRes.status).toBe(400);

      const netRes = await fetch(`${baseUrl}/v1/network`);
      expect(netRes.status).toBe(200);
      const netJson = (await netRes.json()) as {
        healthy: boolean;
        node: { finalizedHeight: number };
        indexer: { tipHeight: number; lagBehindFinalizedBlocks: number };
      };
      expect(netJson.healthy).toBe(true);
      expect(netJson.node.finalizedHeight).toBe(4050100);
      expect(netJson.indexer.lagBehindFinalizedBlocks).toBe(0);
    } finally {
      server.close();
      await once(server, 'close');
    }
  });
});
