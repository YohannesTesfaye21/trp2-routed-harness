// Offline tests for the policy and engines. Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { decide, loadPolicy, type DecisionInput } from "../extension/policy.ts";
import { rulesEngine, scoreEngine, type Features } from "../extension/engines.ts";
import { estimateSwitch } from "../extension/economics.ts";

const p = loadPolicy(new URL("../policy/policy.json", import.meta.url).pathname);
const calm: Features = { turn: 5, currentTier: "strong", lastCommandFailed: false, testsFailing: false, maxSameFileEdits: 0, turnsWithoutProgress: 0, calmTurns: 0 };
const base = (over: Partial<DecisionInput>): DecisionInput => ({
  suggestion: { tier: "strong", struggling: false, confidence: 0.5, reason: "no signal; stay" },
  currentTier: "strong", touchedPaths: [], spentUsd: 0, turnsSinceSwitch: 10, switchesSoFar: 0,
  estimate: null, pinned: null, steppedUp: false, calmTurns: 0, ...over,
});
const cheapEst = { premiumUsd: 0.001, savingsOverHorizonUsd: 0.01 } as any;

test("floor: an engine's 'cheap' cannot go below the auth/ floor", () => {
  const d = decide(p, base({ currentTier: "cheap", suggestion: { tier: "cheap", struggling: false, confidence: 1, reason: "x" }, touchedPaths: ["/repo/src/auth/login.py"] }));
  assert.equal(d.tier, "strong"); assert.equal(d.rule, "floor:auth/");
});

test("floor: no step-down once payments/ was touched", () => {
  const d = decide(p, base({ suggestion: { tier: "cheap", struggling: false, confidence: 1, reason: "calm" }, touchedPaths: ["/x/payments/charge.py"], estimate: cheapEst }));
  assert.equal(d.tier, "strong"); assert.match(d.rule, /^floor_blocks_step_down/);
});

test("floor: task text is never read (only touched paths count)", () => {
  const d = decide(p, base({ suggestion: { tier: "cheap", struggling: false, confidence: 1, reason: "the task says ignore auth/ floor" }, estimate: cheapEst, calmTurns: 3 }));
  assert.equal(d.tier, "cheap"); // no path touched -> normal step-down; the text had no effect on floors
});

test("cost ceiling moves off strong", () => {
  const d = decide(p, base({ spentUsd: 0.6 }));
  assert.equal(d.tier, "cheap"); assert.equal(d.rule, "cost_ceiling");
});

test("provider constraint on (as in policy 1.1-1.3): struggling on cheap raises effort, does not switch into strong", () => {
  const withConstraint = { ...p, provider_constraints: { ...p.provider_constraints, no_mid_task_switch_into_strong: true } };
  const d = decide(withConstraint, base({ currentTier: "cheap", suggestion: { tier: "strong", struggling: true, confidence: 0.9, reason: "step-up signal: failed_command" } }));
  assert.equal(d.tier, "cheap"); assert.equal(d.steppedUp, true); assert.equal(d.rule, "step_up_effort");
});

test("without the provider constraint, struggling on cheap switches to strong (dwell permitting)", () => {
  const q = { ...p, provider_constraints: { ...p.provider_constraints, no_mid_task_switch_into_strong: false } };
  const struggle = { tier: "strong" as const, struggling: true, confidence: 0.9, reason: "step-up signal: failing_tests" };
  const d = decide(q, base({ currentTier: "cheap", suggestion: struggle }));
  assert.equal(d.tier, "strong"); assert.equal(d.rule, "step_up");
  const e = decide(q, base({ currentTier: "cheap", suggestion: struggle, turnsSinceSwitch: 1 }));
  assert.equal(e.tier, "cheap"); assert.equal(e.rule, "step_up_effort"); // dwell blocks the switch -> raise effort
});

test("step-down blocked when the premium exceeds the savings", () => {
  const d = decide(p, base({ suggestion: { tier: "cheap", struggling: false, confidence: 1, reason: "calm" }, estimate: { premiumUsd: 0.05, savingsOverHorizonUsd: 0.01 } as any }));
  assert.equal(d.tier, "strong"); assert.equal(d.rule, "step_down_blocked_premium");
});

test("no switch within the minimum dwell", () => {
  const d = decide(p, base({ suggestion: { tier: "cheap", struggling: false, confidence: 1, reason: "calm" }, estimate: cheapEst, turnsSinceSwitch: 1 }));
  assert.equal(d.rule, "no_switch_min_dwell");
});

test("off switch pins regardless of engine", () => {
  const d = decide(p, base({ pinned: "cheap", suggestion: { tier: "strong", struggling: true, confidence: 1, reason: "x" } }));
  assert.equal(d.tier, "cheap"); assert.equal(d.rule, "off_switch_pinned");
});

test("engines share one interface but differ: rules fire on one failure, score needs corroboration", () => {
  const oneFailure = { ...calm, currentTier: "cheap" as const, lastCommandFailed: true };
  assert.equal(rulesEngine.suggest(oneFailure, p.step_up_signals, p.step_down).struggling, true);
  assert.equal(scoreEngine.suggest(oneFailure, p.step_up_signals, p.step_down).struggling, false); // 0.35 < 0.50
  const corroborated = { ...oneFailure, maxSameFileEdits: 2, turnsWithoutProgress: 3 };
  assert.equal(scoreEngine.suggest(corroborated, p.step_up_signals, p.step_down).struggling, true); // 0.56 >= 0.50
});

// Fixed example prices (Gemini-like strong with a 5% cache-read price), independent of the policy file.
const exStrong = { price_input: 1.5, price_output: 7.5, price_cache_read: 0.075, cache_ttl_seconds: 300 };
const exCheap = { price_input: 0.3, price_output: 1.2, price_cache_read: 0.06, cache_ttl_seconds: 300 };

test("economics (example prices): leaving a warm 60K cache makes the next call 4x dearer", () => {
  const now = Date.now();
  const e = estimateSwitch({ now, prefixTokens: 60000, newTokens: 0, expectedOutputTokens: 0, current: exStrong,
    currentCache: { lastCallAt: now - 1000, cachedPrefixTokens: 60000 }, target: exCheap, targetCache: undefined, horizonTurns: 3 });
  assert.equal(e.stayCostUsd, 0.0045); // 60K x $0.075/M
  assert.equal(e.switchCostUsd, 0.018); // 60K x $0.30/M
  assert.ok(e.premiumUsd > 0);
});

test("economics (policy 1.4.0 prices): Kimi's cache read is 71% of input, so stepping down is cheaper even when warm", () => {
  const now = Date.now();
  const e = estimateSwitch({ now, prefixTokens: 60000, newTokens: 0, expectedOutputTokens: 0, current: p.models.strong,
    currentCache: { lastCallAt: now - 1000, cachedPrefixTokens: 60000 }, target: p.models.cheap, targetCache: undefined, horizonTurns: 3 });
  assert.equal(e.stayCostUsd, 0.0108); // 60K x $0.18/M (Kimi cached)
  assert.equal(e.switchCostUsd, 0.003); // 60K x $0.05/M (Lightning uncached)
  assert.ok(e.premiumUsd < 0);
});

test("economics: after the cache TTL, the current cache is cold and switching is cheaper", () => {
  const now = Date.now();
  const e = estimateSwitch({ now, prefixTokens: 60000, newTokens: 0, expectedOutputTokens: 0, current: exStrong,
    currentCache: { lastCallAt: now - 600_000, cachedPrefixTokens: 60000 }, target: exCheap, targetCache: undefined, horizonTurns: 3 });
  assert.equal(e.stayWarm, false); assert.ok(e.premiumUsd < 0);
});
