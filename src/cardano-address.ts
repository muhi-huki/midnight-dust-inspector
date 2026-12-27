/**
 * Pure zero-dependency RFC-173 Bech32 & CIP-19 Cardano Shelley address resolver.
 *
 * Midnight's GraphQL v4 `dustGenerationStatus` and `dustGenerations` queries
 * strictly require Bech32 Cardano reward addresses (`stake1...` / `stake_test1...`),
 * while most Cardano wallets (Lace, Eternl, Vespr, Nami) display a 57-byte Shelley
 * base payment address (`addr1q...` / `addr_test1q...`).
 */

const BECH32_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const BECH32_GENERATORS = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3] as const;
const MAX_CARDANO_BECH32_LENGTH = 130;

export class CardanoAddressError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CardanoAddressError';
  }
}

function polymod(values: readonly number[]): number {
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) {
      if (((top >>> i) & 1) !== 0) {
        chk ^= BECH32_GENERATORS[i]!;
      }
    }
  }
  return chk;
}

function hrpExpand(hrp: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) >>> 5);
  out.push(0);
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) & 31);
  return out;
}

function createChecksum(hrp: string, data: readonly number[]): number[] {
  const values = [...hrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0];
  const mod = polymod(values) ^ 1;
  const out: number[] = [];
  for (let p = 0; p < 6; p++) {
    out.push((mod >>> (5 * (5 - p))) & 31);
  }
  return out;
}

function verifyChecksum(hrp: string, dataWithChecksum: readonly number[]): boolean {
  return polymod([...hrpExpand(hrp), ...dataWithChecksum]) === 1;
}

export function decodeBech32(input: string): { hrp: string; bytes: Uint8Array } {
  const trimmed = input.trim();
  if (trimmed.length < 8 || trimmed.length > MAX_CARDANO_BECH32_LENGTH) {
    throw new CardanoAddressError('Invalid Bech32 address length');
  }
  if (trimmed !== trimmed.toLowerCase() && trimmed !== trimmed.toUpperCase()) {
    throw new CardanoAddressError('Mixed-case Bech32 addresses are invalid');
  }
  const lower = trimmed.toLowerCase();
  const sep = lower.lastIndexOf('1');
  if (sep < 1 || sep + 7 > lower.length) {
    throw new CardanoAddressError('Invalid Bech32 separator position');
  }
  const hrp = lower.slice(0, sep);
  const words: number[] = [];
  for (let i = sep + 1; i < lower.length; i++) {
    const idx = BECH32_CHARSET.indexOf(lower[i]!);
    if (idx === -1) {
      throw new CardanoAddressError(`Invalid Bech32 character "${lower[i]}"`);
    }
    words.push(idx);
  }
  if (!verifyChecksum(hrp, words)) {
    throw new CardanoAddressError('Bech32 checksum verification failed');
  }
  const payload5 = words.slice(0, -6);
  const bytes = convertBits(payload5, 5, 8, false);
  return { hrp, bytes: Uint8Array.from(bytes) };
}

export function encodeBech32(hrp: string, bytes: Uint8Array): string {
  const words = convertBits(Array.from(bytes), 8, 5, true);
  const checksum = createChecksum(hrp, words);
  let out = `${hrp}1`;
  for (const w of [...words, ...checksum]) {
    out += BECH32_CHARSET[w]!;
  }
  return out;
}

function convertBits(data: readonly number[], fromBits: number, toBits: number, pad: boolean): number[] {
  let acc = 0;
  let bits = 0;
  const ret: number[] = [];
  const maxv = (1 << toBits) - 1;
  for (const value of data) {
    if (value < 0 || value >>> fromBits !== 0) {
      throw new CardanoAddressError('Invalid bit group value');
    }
    acc = (acc << fromBits) | value;
    bits += fromBits;
    while (bits >= toBits) {
      bits -= toBits;
      ret.push((acc >>> bits) & maxv);
    }
  }
  if (pad) {
    if (bits > 0) {
      ret.push((acc << (toBits - bits)) & maxv);
    }
  } else if (bits >= fromBits || ((acc << (toBits - bits)) & maxv) !== 0) {
    throw new CardanoAddressError('Non-zero Bech32 padding bits');
  }
  return ret;
}

function toHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('hex');
}

export interface ResolvedCardanoRewardAddress {
  readonly inputAddress: string;
  readonly inputKind: 'shelley_base_address' | 'shelley_reward_address' | 'hex_reward_address';
  readonly cardanoNetwork: 'mainnet' | 'testnet';
  readonly stakeCredentialKind: 'key_hash' | 'script_hash';
  readonly rewardAddressBech32: string;
  readonly rewardAddressHex: string;
  readonly stakeCredentialHex: string;
}

/**
 * Resolves a Cardano Shelley base address (`addr1...` / `addr_test1...`),
 * reward address (`stake1...` / `stake_test1...`), or 29-byte hex reward address
 * (`e1...` / `f1...` / `e0...` / `f0...`) into the canonical Bech32 reward address
 * required by Midnight's GraphQL v4 Indexer.
 */
export function resolveCardanoRewardAddress(rawInput: string): ResolvedCardanoRewardAddress {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new CardanoAddressError('Cardano address is required');
  }

  // Case 1: 29-byte hex Cardano reward address (header 0xe0, 0xe1, 0xf0, 0xf1 + 28-byte hash)
  const cleanHex = trimmed.startsWith('0x') || trimmed.startsWith('0X') ? trimmed.slice(2) : trimmed;
  if (/^[0-9a-fA-F]{58}$/.test(cleanHex)) {
    const bytes = Uint8Array.from(Buffer.from(cleanHex.toLowerCase(), 'hex'));
    const header = bytes[0]!;
    const addrType = header >>> 4;
    const netTag = header & 0x0f;
    if ((addrType !== 14 && addrType !== 15) || (netTag !== 0 && netTag !== 1)) {
      throw new CardanoAddressError(
        '29-byte hex reward address must start with e1/f1 (Cardano Mainnet) or e0/f0 (Cardano Testnet)',
      );
    }
    const cardanoNetwork = netTag === 1 ? 'mainnet' : 'testnet';
    const hrp = cardanoNetwork === 'mainnet' ? 'stake' : 'stake_test';
    return {
      inputAddress: trimmed,
      inputKind: 'hex_reward_address',
      cardanoNetwork,
      stakeCredentialKind: addrType === 14 ? 'key_hash' : 'script_hash',
      rewardAddressBech32: encodeBech32(hrp, bytes),
      rewardAddressHex: toHex(bytes),
      stakeCredentialHex: toHex(bytes.subarray(1)),
    };
  }

  // Case 2: Bech32 Cardano address (`addr1...`, `addr_test1...`, `stake1...`, `stake_test1...`)
  const { hrp, bytes } = decodeBech32(trimmed);
  if (bytes.length < 1) {
    throw new CardanoAddressError('Decoded Cardano address is empty');
  }
  const header = bytes[0]!;
  const addrType = header >>> 4;
  const netTag = header & 0x0f;
  if (netTag !== 0 && netTag !== 1) {
    throw new CardanoAddressError(`Unsupported Cardano network ID ${netTag} in address header`);
  }
  const cardanoNetwork = netTag === 1 ? 'mainnet' : 'testnet';
  const expectedStakeHrp = cardanoNetwork === 'mainnet' ? 'stake' : 'stake_test';
  const expectedAddrHrp = cardanoNetwork === 'mainnet' ? 'addr' : 'addr_test';

  // CIP-19 Reward address: header type 14 (keyhash) or 15 (scripthash), 29 bytes total
  if (hrp === 'stake' || hrp === 'stake_test') {
    if (hrp !== expectedStakeHrp) {
      throw new CardanoAddressError(`Address prefix "${hrp}" does not match header network (${cardanoNetwork})`);
    }
    if ((addrType !== 14 && addrType !== 15) || bytes.length !== 29) {
      throw new CardanoAddressError('Invalid Cardano stake/reward address payload');
    }
    return {
      inputAddress: trimmed,
      inputKind: 'shelley_reward_address',
      cardanoNetwork,
      stakeCredentialKind: addrType === 14 ? 'key_hash' : 'script_hash',
      rewardAddressBech32: encodeBech32(expectedStakeHrp, bytes),
      rewardAddressHex: toHex(bytes),
      stakeCredentialHex: toHex(bytes.subarray(1)),
    };
  }

  // CIP-19 Shelley payment address
  if (hrp === 'addr' || hrp === 'addr_test') {
    if (hrp !== expectedAddrHrp) {
      throw new CardanoAddressError(`Address prefix "${hrp}" does not match header network (${cardanoNetwork})`);
    }
    if (addrType === 6 || addrType === 7) {
      throw new CardanoAddressError(
        'Enterprise Cardano addresses (addr1v… / addr1w…) have no stake credential; Midnight cNIGHT DUST generation requires a staked Shelley address (addr1q… / stake1…).',
      );
    }
    if (addrType === 4 || addrType === 5) {
      throw new CardanoAddressError(
        'Pointer Cardano addresses do not embed a stake hash directly; pass the stake1… reward address instead.',
      );
    }
    if (addrType < 0 || addrType > 3 || bytes.length !== 57) {
      throw new CardanoAddressError('Unsupported Cardano payment address format (expected 57-byte Shelley base address)');
    }
    // Base address types 0 & 2 carry a stake key hash (reward type 14); types 1 & 3 carry a stake script hash (reward type 15)
    const stakeIsKeyHash = addrType === 0 || addrType === 2;
    const rewardHeader = ((stakeIsKeyHash ? 14 : 15) << 4) | netTag;
    const stakeCred = bytes.subarray(29, 57);
    const rewardBytes = new Uint8Array(29);
    rewardBytes[0] = rewardHeader;
    rewardBytes.set(stakeCred, 1);
    return {
      inputAddress: trimmed,
      inputKind: 'shelley_base_address',
      cardanoNetwork,
      stakeCredentialKind: stakeIsKeyHash ? 'key_hash' : 'script_hash',
      rewardAddressBech32: encodeBech32(expectedStakeHrp, rewardBytes),
      rewardAddressHex: toHex(rewardBytes),
      stakeCredentialHex: toHex(stakeCred),
    };
  }

  throw new CardanoAddressError(
    `Unsupported Bech32 prefix "${hrp}" (expected Cardano addr1…, stake1…, addr_test1…, or stake_test1…)`,
  );
}
