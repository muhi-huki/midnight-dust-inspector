# Midnight `cNIGHT` → `DUST` Readiness & Delegation Inspector

Open-source TypeScript REST API, library, and CLI for inspecting **Midnight Mainnet & Preview** `cNIGHT` → `DUST` fee generation, NightSync finality readiness, and live network health — powered by the **[DARIA Public Midnight Gateway](https://night.dariait.com)** (`/api/indexer` GraphQL v4 & `/api/rpc` Guarded JSON-RPC 2.0).

- **Live interactive UI:** [https://night.dariait.com/#projects](https://night.dariait.com/#projects)
- **Live hosted API:** `https://night.dariait.com/api/projects/dust-inspector/...`
- **Source repository:** [https://github.com/muhi-huki/midnight-dust-inspector](https://github.com/muhi-huki/midnight-dust-inspector)

## Why This Exists

Midnight `DUST` (the renewable network fee resource) is generated from `cNIGHT` held in a **Cardano Shelley wallet**, bridged via NightSync:

1. **Midnight's GraphQL v4 Indexer rejects `addr1…` payment addresses** — `dustGenerationStatus` only accepts Bech32 **`stake1…` / `stake_test1…` Cardano reward addresses**, whereas wallets like Lace, Eternl, and Vespr display your 57-byte `addr1q…` Shelley base address.
2. **Zero runtime npm dependencies** — This service decodes CIP-19 Cardano `addr1…`, `stake1…`, or 29-byte hex reward addresses natively in pure TypeScript, queries `https://night.dariait.com/api/indexer` and `https://night.dariait.com/api/rpc` with built-in TTL caching, and computes human-readable metrics:
   - Whether NightSync has indexed your Cardano `cNIGHT` position or whether it is still inside the **~12-hour Cardano finality window**
   - Designated `mn_dust1…` target address (including whether it delegates to the public DARIA zero-DUST sponsor pool)
   - Backing `cNIGHT` balance (`1 cNIGHT = 10^6 STAR`)
   - Current vs. maximum `DUST` capacity (`5 DUST` max cap per `1 cNIGHT`, `1 DUST = 10^15 SPECK`), fill percentage, regeneration rate (`DUST/hour` & `DUST/day` over the 7-day full-regeneration window), ETA to 100% capacity, and estimated daily sponsored Compact transactions

---

## Quickstart

Requires **Node.js 22+**.

```bash
npm install
npm test
```

### Run the CLI Against Live Midnight Mainnet

```bash
# 1. Inspect any Cardano addr1... or stake1... address (example: DARIA's public sponsor pool wallet)
npm run cli -- inspect addr1qx7ej0j85k50el7r5qp43teg7htx7hd4qyjmjhynjqj4n6vy2mr0wzsj2qf44vf6qtpf063l69gct0ltd9wzzhxgg5wqgf52ev

# 2. Estimate DUST regeneration & daily transaction capacity for 1,000 cNIGHT
npm run cli -- estimate 1000

# 3. Check live Midnight Mainnet Node RPC + GraphQL v4 Indexer + DARIA Sponsor Pool status
npm run cli -- network
```

### Run the Public HTTP API Server

```bash
npm run dev
# Listening on http://0.0.0.0:8787 (upstream: https://night.dariait.com)
```

| Method & Path | Description |
| --- | --- |
| `GET /` | Interactive HTML quickstart (or JSON directory with `Accept: application/json`) |
| `GET /openapi.json` | OpenAPI 3.1 specification for AI agents and API clients |
| `GET /v1/health` | Service liveness check |
| `GET /v1/network?network=mainnet\|preview` | Live Midnight Node RPC peers, finalized height, GraphQL v4 Indexer tip, lag, and DARIA sponsor pool balance |
| `GET /v1/inspect/:address?network=mainnet\|preview` | Inspect any Cardano `addr1…`, `stake1…`, or 29-byte hex reward address |
| `POST /v1/inspect` | Batch-inspect up to 20 Cardano addresses in a single GraphQL v4 query (`{"addresses": ["addr1…"]}`) |
| `GET /v1/estimate?cnight=1000&txFeeDust=0.35` | Pure protocol math calculator for `cNIGHT` → `DUST` yield and daily transaction capacity |

---

## Upstream Midnight Gateway (`https://night.dariait.com`)

By default, this project hooks directly onto **[https://night.dariait.com](https://night.dariait.com)** — no local 500+ GB Midnight Archive Node, Cardano follower, or Postgres Indexer required:

- **GraphQL v4 Read-Only Indexer:** `https://night.dariait.com/api/indexer` (Preview: `/api/preview/indexer`)
- **Guarded Node JSON-RPC 2.0:** `https://night.dariait.com/api/rpc` (Preview: `/api/preview/rpc`)
- **Standalone DUST Fee Sponsor (`midnight-js` & `@midnightntwrk/passport`):** `https://night.dariait.com/api/sponsor`
- **1-Click Zero-DUST Verifiable M2M Agreements & AI Agent Skill:** [`https://night.dariait.com/SKILL.md`](https://night.dariait.com/SKILL.md)

Anonymous upstream rate limit is `30 req/min` (mitigated automatically by this server's `CACHE_TTL_MS=10000` cache). To unlock `120 req/min`, set `DARIA_API_TOKEN` (see [https://night.dariait.com/#dust-api](https://night.dariait.com/#dust-api)).

## License

[MIT](./LICENSE)
