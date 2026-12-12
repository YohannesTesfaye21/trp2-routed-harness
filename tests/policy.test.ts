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

test("provider constraint: struggling on cheap raises effort, does not switch into strong", () => {
  const d = decide(p, base({ currentTier: "cheap", suggestion: { tier: "strong", struggling: true, confidence: 0.9, reason: "step-up signal: failed_command" } }));
  assert.equal(d.tier, "cheap"); assert.equal(d.steppedUp, true); assert.equal(d.rule, "step_up_effort");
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

test("economics: switching away from a warm 60K cache costs more on the next call", () => {
  const now = Date.now();
  const e = estimateSwitch({ now, prefixTokens: 60000, newTokens: 0, expectedOutputTokens: 0, current: p.models.strong,
    currentCache: { lastCallAt: now - 1000, cachedPrefixTokens: 60000 }, target: p.models.cheap, targetCache: undefined, horizonTurns: 3 });
  assert.equal(e.stayCostUsd, 0.0045); // 60K x $0.075/M
  assert.equal(e.switchCostUsd, 0.018); // 60K x $0.30/M
  assert.ok(e.premiumUsd > 0);
});

test("economics: after the cache TTL, the current cache is cold and switching is cheaper", () => {
  const now = Date.now();
  const e = estimateSwitch({ now, prefixTokens: 60000, newTokens: 0, expectedOutputTokens: 0, current: p.models.strong,
    currentCache: { lastCallAt: now - 600_000, cachedPrefixTokens: 60000 }, target: p.models.cheap, targetCache: undefined, horizonTurns: 3 });
  assert.equal(e.stayWarm, false); assert.ok(e.premiumUsd < 0);
});
