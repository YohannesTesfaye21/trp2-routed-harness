// Switch economics: price "stay" vs "switch" for the NEXT call, before the switch happens.
// Caches are per model. A model's cache is warm only if it answered within its cache TTL.
// All prices are reference prices from the policy (US$ per 1M tokens). Actual spend is $0.

export interface ModelPrice {
  price_input: number;
  price_output: number;
  price_cache_read: number;
  cache_ttl_seconds: number;
}

export interface CacheState {
  lastCallAt: number; // ms epoch of this model's last answer, 0 = never
  cachedPrefixTokens: number; // prefix this model has seen (and may have cached)
}

export interface Estimate {
  prefixTokens: number; // tokens the next request will resend
  newTokens: number; // tool output added since the last request (not cacheable yet)
  expectedOutputTokens: number;
  stayWarm: boolean;
  targetWarm: boolean;
  stayCostUsd: number;
  switchCostUsd: number;
  premiumUsd: number; // switch - stay. Positive = switching costs extra on the next call.
  savingsOverHorizonUsd: number; // per-turn saving after the switch x horizon (negative when stepping up)
  note: string;
}

const M = 1_000_000;

export function isWarm(c: CacheState | undefined, p: ModelPrice, now: number): boolean {
  return !!c && c.lastCallAt > 0 && now - c.lastCallAt < p.cache_ttl_seconds * 1000;
}

/** Cost of the next call on one model, given how much of the prefix that model has cached. */
export function callCost(p: ModelPrice, cachedTokens: number, uncachedTokens: number, outTokens: number): number {
  return (cachedTokens * p.price_cache_read + uncachedTokens * p.price_input + outTokens * p.price_output) / M;
}

export function estimateSwitch(args: {
  now: number;
  prefixTokens: number;
  newTokens: number;
  expectedOutputTokens: number;
  current: ModelPrice;
  currentCache?: CacheState;
  target: ModelPrice;
  targetCache?: CacheState;
  horizonTurns: number;
}): Estimate {
  const { now, prefixTokens, newTokens, expectedOutputTokens: out } = args;
  const stayWarm = isWarm(args.currentCache, args.current, now);
  const targetWarm = isWarm(args.targetCache, args.target, now);

  // Stay: warm cache covers the prefix it has seen; the rest is full price.
  const stayCached = stayWarm ? Math.min(prefixTokens, args.currentCache!.cachedPrefixTokens) : 0;
  const stayCostUsd = callCost(args.current, stayCached, prefixTokens - stayCached + newTokens, out);

  // Switch: the target only has a cache if it answered recently in this session (e.g. we switched back).
  const tgtCached = targetWarm ? Math.min(prefixTokens, args.targetCache!.cachedPrefixTokens) : 0;
  const switchCostUsd = callCost(args.target, tgtCached, prefixTokens - tgtCached + newTokens, out);

  // Steady-state per-turn cost once each model is warm, to price what the switch saves later.
  const warmTurn = (p: ModelPrice) => callCost(p, prefixTokens, newTokens, out);
  const savingsOverHorizonUsd = (warmTurn(args.current) - warmTurn(args.target)) * args.horizonTurns;

  const premiumUsd = switchCostUsd - stayCostUsd;
  const note = !stayWarm
    ? "current cache cold (idle > TTL, compaction or first call): switch premium is only the price difference"
    : targetWarm
      ? "both caches warm"
      : "current cache warm, target cold: switching pays the full prefix at the target's input price";
  return {
    prefixTokens, newTokens, expectedOutputTokens: out, stayWarm, targetWarm,
    stayCostUsd: round6(stayCostUsd), switchCostUsd: round6(switchCostUsd), premiumUsd: round6(premiumUsd),
    savingsOverHorizonUsd: round6(savingsOverHorizonUsd), note,
  };
}

export function round6(x: number): number {
  return Math.round(x * 1e6) / 1e6;
}
