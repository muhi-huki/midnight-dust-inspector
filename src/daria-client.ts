import {
  resolveCardanoRewardAddress,
  type ResolvedCardanoRewardAddress,
} from './cardano-address.js';
import {
  computeDustCapacityMetrics,
  DARIA_PUBLIC_SPONSOR_DUST_ADDRESS,
  formatDustFromSpeck,
  type DustCapacityMetrics,
} from './dust-math.js';

export type MidnightNetwork = 'mainnet' | 'preview';

export class DariaUpstreamError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'DariaUpstreamError';
  }
}

export interface DariaClientOptions {
  gatewayBaseUrl?: string;
  apiToken?: string;
  cacheTtlMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export type ReadinessState =
  | 'ACTIVE_GENERATING'
  | 'REGISTERED_NO_CNIGHT'
  | 'UNREGISTERED_OR_AWAITING_FINALITY';

export interface DustInspectionEntry {
  readonly queryAddress: string;
  readonly resolved: ResolvedCardanoRewardAddress;
  readonly network: MidnightNetwork;
  readonly readiness: ReadinessState;
  readonly readinessExplanation: string;
  readonly registered: boolean;
  readonly designatedDustAddress: string | null;
  readonly delegatedToDariaSponsorPool: boolean;
  readonly utxoTxHash: string | null;
  readonly utxoOutputIndex: number | null;
  readonly metrics: DustCapacityMetrics;
  readonly registrationsCount: number;
}

export interface NetworkHealthReport {
  readonly network: MidnightNetwork;
  readonly upstreamGateway: string;
  readonly healthy: boolean;
  readonly node: {
    readonly peers: number;
    readonly isSyncing: boolean;
    readonly finalizedHeight: number | null;
    readonly finalizedHash: string | null;
  };
  readonly indexer: {
    readonly tipHeight: number | null;
    readonly tipHash: string | null;
    readonly tipTimestampIso: string | null;
    readonly protocolVersion: number | null;
    readonly lagBehindFinalizedBlocks: number | null;
  };
  readonly dariaSponsorPool: {
    readonly availableSpecks: string | null;
    readonly availableDust: string | null;
    readonly sponsorDustAddress: string;
  };
  readonly asOf: string;
}

const DUST_INSPECT_QUERY = `query InspectDust($addrs: [CardanoRewardAddress!]!) {
  dustGenerationStatus(cardanoRewardAddresses: $addrs) {
    cardanoRewardAddress
    dustAddress
    registered
    nightBalance
    generationRate
    maxCapacity
    currentCapacity
    utxoTxHash
    utxoOutputIndex
  }
  dustGenerations(cardanoRewardAddresses: $addrs) {
    cardanoRewardAddress
    registrations {
      dustAddress
      valid
    }
  }
}`;

const NETWORK_INDEXER_QUERY = `{
  block {
    height
    hash
    timestamp
    protocolVersion
  }
}`;

interface CacheRecord<T> {
  expiresAt: number;
  value: T;
}

export class DariaGatewayClient {
  readonly gatewayBaseUrl: string;
  private readonly apiToken: string | undefined;
  private readonly cacheTtlMs: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly cache = new Map<string, CacheRecord<unknown>>();
  private readonly inFlight = new Map<string, Promise<unknown>>();

  constructor(options?: DariaClientOptions) {
    const base = (options?.gatewayBaseUrl ?? 'https://night.dariait.com').trim().replace(/\/+$/, '');
    this.gatewayBaseUrl = base || 'https://night.dariait.com';
    this.apiToken = options?.apiToken?.trim() || undefined;
    this.cacheTtlMs = options?.cacheTtlMs ?? 10_000;
    this.timeoutMs = options?.timeoutMs ?? 8_000;
    this.fetchImpl = options?.fetchImpl ?? fetch;
  }

  private apiPrefix(network: MidnightNetwork): string {
    return network === 'preview' ? `${this.gatewayBaseUrl}/api/preview` : `${this.gatewayBaseUrl}/api`;
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    return {
      'User-Agent': 'midnight-dust-inspector/1.0 (+https://night.dariait.com)',
      Accept: 'application/json',
      ...(this.apiToken ? { Authorization: `Bearer ${this.apiToken}` } : {}),
      ...extra,
    };
  }

  private async cached<T>(key: string, loader: () => Promise<T>): Promise<T> {
    if (this.cacheTtlMs > 0) {
      const hit = this.cache.get(key) as CacheRecord<T> | undefined;
      if (hit && Date.now() < hit.expiresAt) return hit.value;
      const pending = this.inFlight.get(key) as Promise<T> | undefined;
      if (pending) return pending;
    }

    const promise = loader().finally(() => {
      this.inFlight.delete(key);
    });
    if (this.cacheTtlMs > 0) {
      this.inFlight.set(key, promise);
    }

    const value = await promise;
    if (this.cacheTtlMs > 0) {
      if (this.cache.size >= 500) {
        const oldestKey = this.cache.keys().next().value;
        if (oldestKey !== undefined) this.cache.delete(oldestKey);
      }
      this.cache.set(key, { expiresAt: Date.now() + this.cacheTtlMs, value });
    }
    return value;
  }

  async queryGraphql<TData>(
    network: MidnightNetwork,
    query: string,
    variables?: Record<string, unknown>,
  ): Promise<TData> {
    const res = await this.fetchImpl(`${this.apiPrefix(network)}/indexer`, {
      method: 'POST',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(variables ? { query, variables } : { query }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    let payload: unknown;
    try {
      payload = await res.json();
    } catch {
      throw new DariaUpstreamError(502, `DARIA Indexer returned non-JSON HTTP ${res.status}`);
    }
    const obj = (typeof payload === 'object' && payload !== null ? payload : {}) as {
      data?: TData;
      error?: string;
      errors?: Array<{ message?: string }>;
    };
    if (!res.ok || (Array.isArray(obj.errors) && obj.errors.length > 0)) {
      const msg =
        obj.errors?.[0]?.message || obj.error || `DARIA Indexer HTTP ${res.status}`;
      throw new DariaUpstreamError(res.status >= 400 ? res.status : 502, msg);
    }
    if (!obj.data) {
      throw new DariaUpstreamError(502, 'DARIA Indexer response did not include a data object');
    }
    return obj.data;
  }

  async callRpc<TResult>(
    network: MidnightNetwork,
    method: string,
    params: unknown[] = [],
  ): Promise<TResult> {
    const res = await this.fetchImpl(`${this.apiPrefix(network)}/rpc`, {
      method: 'POST',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    let payload: unknown;
    try {
      payload = await res.json();
    } catch {
      throw new DariaUpstreamError(502, `DARIA RPC returned non-JSON HTTP ${res.status}`);
    }
    const obj = (typeof payload === 'object' && payload !== null ? payload : {}) as {
      result?: TResult;
      error?: { message?: string } | string;
    };
    if (!res.ok || obj.error !== undefined) {
      const msg =
        typeof obj.error === 'string'
          ? obj.error
          : obj.error?.message || `DARIA RPC HTTP ${res.status}`;
      throw new DariaUpstreamError(res.status >= 400 ? res.status : 502, msg);
    }
    return obj.result as TResult;
  }

  async inspectAddresses(
    rawAddresses: readonly string[],
    network: MidnightNetwork = 'mainnet',
  ): Promise<DustInspectionEntry[]> {
    if (rawAddresses.length === 0) {
      throw new Error('Provide at least 1 Cardano address to inspect');
    }
    if (rawAddresses.length > 20) {
      throw new Error('Maximum 20 addresses per batch inspection request');
    }

    const resolvedList = rawAddresses.map((addr) => resolveCardanoRewardAddress(addr));
    const uniqueRewardBech32 = Array.from(
      new Set(resolvedList.map((r) => r.rewardAddressBech32)),
    );
    const cacheKey = `inspect:${network}:${uniqueRewardBech32.slice().sort().join(',')}`;

    interface RawStatusRow {
      cardanoRewardAddress: string;
      dustAddress: string | null;
      registered: boolean;
      nightBalance: string;
      generationRate: string;
      maxCapacity: string;
      currentCapacity: string;
      utxoTxHash: string | null;
      utxoOutputIndex: number | null;
    }
    interface RawGenerationsRow {
      cardanoRewardAddress: string;
      registrations: Array<{ dustAddress: string; valid: boolean }>;
    }

    const data = await this.cached(cacheKey, () =>
      this.queryGraphql<{
        dustGenerationStatus: RawStatusRow[];
        dustGenerations: RawGenerationsRow[];
      }>(network, DUST_INSPECT_QUERY, { addrs: uniqueRewardBech32 }),
    );

    const statusByReward = new Map<string, RawStatusRow>();
    for (const row of data.dustGenerationStatus ?? []) {
      statusByReward.set(row.cardanoRewardAddress, row);
    }
    const regCountByReward = new Map<string, number>();
    for (const row of data.dustGenerations ?? []) {
      regCountByReward.set(
        row.cardanoRewardAddress,
        (row.registrations ?? []).filter((r) => r.valid).length,
      );
    }

    return resolvedList.map((resolved, idx) => {
      const row = statusByReward.get(resolved.rewardAddressBech32);
      const registered = Boolean(row?.registered);
      const dustAddress = row?.dustAddress ?? null;
      const nightStar = BigInt(row?.nightBalance ?? '0');
      const rateSpeck = BigInt(row?.generationRate ?? '0');
      const maxSpeck = BigInt(row?.maxCapacity ?? '0');
      const curSpeck = BigInt(row?.currentCapacity ?? '0');

      const metrics = computeDustCapacityMetrics({
        nightBalanceStar: nightStar,
        currentCapacitySpeck: curSpeck,
        maxCapacitySpeck: maxSpeck,
        generationRateSpeckPerSec: rateSpeck,
      });

      let readiness: ReadinessState;
      let readinessExplanation: string;
      if (registered && nightStar > 0n && rateSpeck > 0n) {
        readiness = 'ACTIVE_GENERATING';
        readinessExplanation =
          `Active on Midnight (${network}): ${metrics.cnightBalance} cNIGHT is generating ${metrics.dustPerDay} DUST/day toward ${dustAddress}.`;
      } else if (registered) {
        readiness = 'REGISTERED_NO_CNIGHT';
        readinessExplanation =
          `Registered to ${dustAddress ?? 'a Midnight DUST address'}, but Midnight currently sees 0 finalized cNIGHT on ${resolved.rewardAddressBech32}. If you recently transferred cNIGHT on Cardano, wait ~12 hours for Cardano finality & NightSync indexing.`;
      } else {
        readiness = 'UNREGISTERED_OR_AWAITING_FINALITY';
        readinessExplanation =
          `No active Midnight DUST designation indexed yet for ${resolved.rewardAddressBech32}. Either DUST generation has not been designated in Lace/Cardano yet, or a recent Cardano registration is still within the ~12-hour Cardano finality window.`;
      }

      return {
        queryAddress: rawAddresses[idx]!,
        resolved,
        network,
        readiness,
        readinessExplanation,
        registered,
        designatedDustAddress: dustAddress,
        delegatedToDariaSponsorPool: dustAddress === DARIA_PUBLIC_SPONSOR_DUST_ADDRESS,
        utxoTxHash: row?.utxoTxHash ?? null,
        utxoOutputIndex: row?.utxoOutputIndex ?? null,
        metrics,
        registrationsCount: regCountByReward.get(resolved.rewardAddressBech32) ?? (registered ? 1 : 0),
      };
    });
  }

  async inspectAddress(
    rawAddress: string,
    network: MidnightNetwork = 'mainnet',
  ): Promise<DustInspectionEntry> {
    const [entry] = await this.inspectAddresses([rawAddress], network);
    return entry!;
  }

  async getNetworkStatus(network: MidnightNetwork = 'mainnet'): Promise<NetworkHealthReport> {
    return this.cached(`network:${network}`, async () => {
      const [indexerData, rpcHealth, finalizedHash, balanceRes] = await Promise.all([
        this.queryGraphql<{
          block: {
            height: number;
            hash: string;
            timestamp: number;
            protocolVersion: number;
          } | null;
        }>(network, NETWORK_INDEXER_QUERY),
        this.callRpc<{ peers: number; isSyncing: boolean }>('mainnet' === network ? 'mainnet' : 'preview', 'system_health'),
        this.callRpc<string>(network, 'chain_getFinalizedHead'),
        this.fetchImpl(`${this.apiPrefix(network)}/balance`, {
          method: 'GET',
          headers: this.headers(),
          signal: AbortSignal.timeout(this.timeoutMs),
        })
          .then(async (r) => (r.ok ? ((await r.json()) as { availableSpecks?: string }) : null))
          .catch(() => null),
      ]);

      let finalizedHeight: number | null = null;
      if (typeof finalizedHash === 'string' && finalizedHash.startsWith('0x')) {
        const header = await this.callRpc<{ number?: string } | null>(
          network,
          'chain_getHeader',
          [finalizedHash],
        ).catch(() => null);
        if (header?.number && /^0x[0-9a-fA-F]+$/.test(header.number)) {
          finalizedHeight = Number.parseInt(header.number, 16);
        }
      }

      const block = indexerData.block;
      const tipHeight = typeof block?.height === 'number' ? block.height : null;
      const lag =
        finalizedHeight !== null && tipHeight !== null
          ? Math.max(0, finalizedHeight - tipHeight)
          : null;
      const availableSpecks =
        typeof balanceRes?.availableSpecks === 'string' ? balanceRes.availableSpecks : null;

      return {
        network,
        upstreamGateway: this.gatewayBaseUrl,
        healthy: !rpcHealth.isSyncing && tipHeight !== null && (lag === null || lag <= 10),
        node: {
          peers: rpcHealth.peers,
          isSyncing: rpcHealth.isSyncing,
          finalizedHeight,
          finalizedHash: finalizedHash ?? null,
        },
        indexer: {
          tipHeight,
          tipHash: block?.hash ?? null,
          tipTimestampIso:
            typeof block?.timestamp === 'number' ? new Date(block.timestamp).toISOString() : null,
          protocolVersion: block?.protocolVersion ?? null,
          lagBehindFinalizedBlocks: lag,
        },
        dariaSponsorPool: {
          availableSpecks,
          availableDust: availableSpecks ? formatDustFromSpeck(BigInt(availableSpecks)) : null,
          sponsorDustAddress: DARIA_PUBLIC_SPONSOR_DUST_ADDRESS,
        },
        asOf: new Date().toISOString(),
      };
    });
  }
}
