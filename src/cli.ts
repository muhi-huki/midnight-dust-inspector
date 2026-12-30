#!/usr/bin/env node
import { DariaGatewayClient, type MidnightNetwork } from './daria-client.js';
import { estimateDustYieldFromCnight } from './dust-math.js';

function usage(): void {
  console.log(`Midnight cNIGHT -> DUST Readiness & Delegation Inspector (powered by https://night.dariait.com)

Usage:
  midnight-dust-inspector inspect <addr1...|stake1...|hex29> [--network mainnet|preview]
  midnight-dust-inspector estimate <cnight_amount> [--tx-fee 0.35]
  midnight-dust-inspector network [--network mainnet|preview]

Environment:
  DARIA_GATEWAY_URL   Upstream DARIA gateway (default: https://night.dariait.com)
  DARIA_API_TOKEN     Optional Bearer token (unlocks 120 req/min)`);
}

function readFlag(args: readonly string[], name: string, fallback: string): string {
  const idx = args.indexOf(name);
  if (idx !== -1 && args[idx + 1]) return args[idx + 1]!;
  return fallback;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const cmd = args[0];
  if (!cmd || cmd === '--help' || cmd === '-h') {
    usage();
    return;
  }

  const client = new DariaGatewayClient({
    gatewayBaseUrl: process.env.DARIA_GATEWAY_URL || 'https://night.dariait.com',
    apiToken: process.env.DARIA_API_TOKEN,
    cacheTtlMs: 0,
  });

  if (cmd === 'estimate') {
    const amount = args[1] ?? '1000';
    const txFee = readFlag(args, '--tx-fee', '0.35');
    console.log(JSON.stringify(estimateDustYieldFromCnight(amount, txFee), null, 2));
    return;
  }

  const rawNet = readFlag(args, '--network', 'mainnet').toLowerCase();
  if (rawNet !== 'mainnet' && rawNet !== 'preview') {
    throw new Error('--network must be mainnet or preview');
  }
  const network: MidnightNetwork = rawNet;

  if (cmd === 'network') {
    console.log(JSON.stringify(await client.getNetworkStatus(network), null, 2));
    return;
  }

  if (cmd === 'inspect') {
    const address = args[1];
    if (!address || address.startsWith('--')) {
      throw new Error('Pass a Cardano addr1... or stake1... address to inspect');
    }
    console.log(JSON.stringify(await client.inspectAddress(address, network), null, 2));
    return;
  }

  throw new Error(`Unknown command "${cmd}". Run with --help for usage.`);
}

main().catch((err: unknown) => {
  console.error('Error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
