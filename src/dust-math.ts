/**
 * Midnight cNIGHT -> DUST protocol units & capacity math.
 *
 * Verified live on Midnight Mainnet:
 * - 1 cNIGHT = 1,000,000 STAR (10^6)
 * - 1 DUST   = 1,000,000,000,000,000 SPECK (10^15)
 * - Max DUST capacity = 5 DUST per 1 cNIGHT
 * - Full regeneration window (0% -> 100% cap) = 604,800 seconds (7 days)
 */

export const STAR_PER_CNIGHT = 1_000_000n;
export const SPECK_PER_DUST = 1_000_000_000_000_000n;
export const MAX_DUST_PER_CNIGHT = 5n;
export const FULL_REGEN_SECONDS = 604_800n; // 7 * 86,400 seconds
export const DEFAULT_REFERENCE_TX_FEE_SPECKS = 350_000_000_000_000n; // 0.35 DUST typical Compact v3 tx

export const DARIA_PUBLIC_SPONSOR_DUST_ADDRESS =
  'mn_dust1wwscg9u84pgufu3q5pn2zy86npdaj8k4ksz0laf5mks9ye23fwqjz05kats';
export const DARIA_PUBLIC_SPONSOR_CARDANO_ADDRESS =
  'addr1qx7ej0j85k50el7r5qp43teg7htx7hd4qyjmjhynjqj4n6vy2mr0wzsj2qf44vf6qtpf063l69gct0ltd9wzzhxgg5wqgf52ev';

export function formatFixedUnits(raw: bigint, decimals: number, maxFractionDigits = 6): string {
  const negative = raw < 0n;
  const abs = negative ? -raw : raw;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  const frac = abs % base;
  if (maxFractionDigits <= 0 || frac === 0n) {
    return `${negative ? '-' : ''}${whole.toString()}.0`;
  }
  const padded = frac.toString().padStart(decimals, '0').slice(0, maxFractionDigits).replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole.toString()}.${padded || '0'}`;
}

export function formatCnightFromStar(star: bigint): string {
  return formatFixedUnits(star, 6, 6);
}

export function formatDustFromSpeck(speck: bigint, maxFractionDigits = 6): string {
  return formatFixedUnits(speck, 15, maxFractionDigits);
}

export function parseDecimalToUnits(input: string | number, decimals: number): bigint {
  const str = String(input).trim();
  if (!/^\d+(?:\.\d+)?$/.test(str)) {
    throw new Error(`Expected a non-negative decimal number, received "${input}"`);
  }
  const [wholePart = '0', fracPart = ''] = str.split('.');
  if (fracPart.length > decimals) {
    throw new Error(`Too many decimal places (maximum ${decimals})`);
  }
  const scaledWhole = BigInt(wholePart) * 10n ** BigInt(decimals);
  const scaledFrac = fracPart ? BigInt(fracPart.padEnd(decimals, '0')) : 0n;
  return scaledWhole + scaledFrac;
}

export interface DustCapacityMetrics {
  readonly nightBalanceStar: string;
  readonly cnightBalance: string;
  readonly currentCapacitySpeck: string;
  readonly currentDust: string;
  readonly maxCapacitySpeck: string;
  readonly maxDust: string;
  readonly fillPercent: number;
  readonly generationRateSpeckPerSec: string;
  readonly dustPerHour: string;
  readonly dustPerDay: string;
  readonly secondsToFullCapacity: number | null;
  readonly hoursToFullCapacity: number | null;
  readonly referenceTxFeeDust: string;
  readonly estimatedTxsAvailableNow: number;
  readonly estimatedTxsGeneratedPerDay: number;
}

export function computeDustCapacityMetrics(params: {
  nightBalanceStar: bigint;
  currentCapacitySpeck: bigint;
  maxCapacitySpeck: bigint;
  generationRateSpeckPerSec: bigint;
  referenceTxFeeSpeck?: bigint;
}): DustCapacityMetrics {
  const refFee =
    params.referenceTxFeeSpeck && params.referenceTxFeeSpeck > 0n
      ? params.referenceTxFeeSpeck
      : DEFAULT_REFERENCE_TX_FEE_SPECKS;

  const fillBps =
    params.maxCapacitySpeck > 0n
      ? Number((params.currentCapacitySpeck * 10_000n) / params.maxCapacitySpeck)
      : 0;
  const fillPercent = Math.min(100, Math.max(0, Math.round(fillBps) / 100));

  const remainingSpeck =
    params.maxCapacitySpeck > params.currentCapacitySpeck
      ? params.maxCapacitySpeck - params.currentCapacitySpeck
      : 0n;

  let secondsToFullCapacity: number | null = null;
  let hoursToFullCapacity: number | null = null;
  if (remainingSpeck === 0n && params.maxCapacitySpeck > 0n) {
    secondsToFullCapacity = 0;
    hoursToFullCapacity = 0;
  } else if (params.generationRateSpeckPerSec > 0n) {
    const secs = Number(
      (remainingSpeck + params.generationRateSpeckPerSec - 1n) / params.generationRateSpeckPerSec,
    );
    secondsToFullCapacity = secs;
    hoursToFullCapacity = Math.round((secs / 3600) * 100) / 100;
  }

  const perHourSpeck = params.generationRateSpeckPerSec * 3_600n;
  const perDaySpeck = params.generationRateSpeckPerSec * 86_400n;

  return {
    nightBalanceStar: params.nightBalanceStar.toString(),
    cnightBalance: formatCnightFromStar(params.nightBalanceStar),
    currentCapacitySpeck: params.currentCapacitySpeck.toString(),
    currentDust: formatDustFromSpeck(params.currentCapacitySpeck),
    maxCapacitySpeck: params.maxCapacitySpeck.toString(),
    maxDust: formatDustFromSpeck(params.maxCapacitySpeck),
    fillPercent,
    generationRateSpeckPerSec: params.generationRateSpeckPerSec.toString(),
    dustPerHour: formatDustFromSpeck(perHourSpeck),
    dustPerDay: formatDustFromSpeck(perDaySpeck),
    secondsToFullCapacity,
    hoursToFullCapacity,
    referenceTxFeeDust: formatDustFromSpeck(refFee),
    estimatedTxsAvailableNow: Number(params.currentCapacitySpeck / refFee),
    estimatedTxsGeneratedPerDay: Number(perDaySpeck / refFee),
  };
}

export interface CnightYieldEstimate {
  readonly cnightInput: string;
  readonly nightBalanceStar: string;
  readonly maxCapacitySpeck: string;
  readonly maxDust: string;
  readonly generationRateSpeckPerSec: string;
  readonly dustPerHour: string;
  readonly dustPerDay: string;
  readonly fullRegenDays: number;
  readonly referenceTxFeeDust: string;
  readonly estimatedSponsoredTxsPerHour: number;
  readonly estimatedSponsoredTxsPerDay: number;
  readonly estimatedSponsoredTxsAtMaxCap: number;
}

export function estimateDustYieldFromCnight(
  cnightAmount: string | number,
  referenceTxFeeDust: string | number = '0.35',
): CnightYieldEstimate {
  const star = parseDecimalToUnits(cnightAmount, 6);
  const refFeeSpeck = parseDecimalToUnits(referenceTxFeeDust, 15);
  if (refFeeSpeck <= 0n) {
    throw new Error('referenceTxFeeDust must be greater than 0');
  }
  // 1 STAR (10^-6 cNIGHT) -> 5 * 10^9 SPECK max capacity (so 10^6 STAR = 1 cNIGHT -> 5 * 10^15 SPECK = 5 DUST)
  const maxCapacitySpeck = star * MAX_DUST_PER_CNIGHT * (SPECK_PER_DUST / STAR_PER_CNIGHT);
  const generationRateSpeckPerSec = maxCapacitySpeck / FULL_REGEN_SECONDS;
  const perHourSpeck = generationRateSpeckPerSec * 3_600n;
  const perDaySpeck = generationRateSpeckPerSec * 86_400n;

  return {
    cnightInput: formatCnightFromStar(star),
    nightBalanceStar: star.toString(),
    maxCapacitySpeck: maxCapacitySpeck.toString(),
    maxDust: formatDustFromSpeck(maxCapacitySpeck),
    generationRateSpeckPerSec: generationRateSpeckPerSec.toString(),
    dustPerHour: formatDustFromSpeck(perHourSpeck),
    dustPerDay: formatDustFromSpeck(perDaySpeck),
    fullRegenDays: 7,
    referenceTxFeeDust: formatDustFromSpeck(refFeeSpeck),
    estimatedSponsoredTxsPerHour: Number((perHourSpeck * 100n) / refFeeSpeck) / 100,
    estimatedSponsoredTxsPerDay: Number(perDaySpeck / refFeeSpeck),
    estimatedSponsoredTxsAtMaxCap: Number(maxCapacitySpeck / refFeeSpeck),
  };
}
