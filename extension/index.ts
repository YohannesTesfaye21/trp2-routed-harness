// copper-route: a Pi extension that routes each LLM call (and each sub-task) to a model + effort.
// Flow per turn:  Pi events -> features -> engine.suggest() -> estimateSwitch() -> policy.decide() -> pi.setModel()
// The decision is made at turn_end, so it applies to the NEXT model request. Each decision is written to
// decisions.jsonl together with the usage the provider reported for the call it governed.

import * as fs from "node:fs";
import * as path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { ENGINES, type Features, type Tier } from "./engines.ts";
import { estimateSwitch, callCost, round6, type CacheState, type Estimate } from "./economics.ts";
import { decide, loadPolicy, type Policy } from "./policy.ts";
import { registerSubtaskTool } from "./subtask.ts";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const POLICY_PATH = process.env.ROUTER_POLICY ?? path.join(HERE, "..", "policy", "policy.json");
const TRACE_DIR = process.env.ROUTER_TRACE_DIR ?? (fs.existsSync("/traces") ? "/traces" : path.join(process.cwd(), ".router"));
const TASK_ID = process.env.ROUTER_TASK_ID ?? "local";
const TEST_FAIL = /(\b\d+ failed\b|\bFAILED\b|AssertionError|\bERROR\b|Traceback \(most recent call last\))/;
const TEST_PASS = /(\b\d+ passed\b|\bPASS(ED)?\b|\bOK\b)/;

interface Usage { input: number; output: number; cacheRead: number; cacheWrite: number }

export default function copperRoute(pi: ExtensionAPI) {
  let policy: Policy;
  try {
    policy = loadPolicy(POLICY_PATH);
  } catch (e) {
    console.error(`[copper-route] cannot load policy ${POLICY_PATH}: ${e}`);
    return;
  }
  const engine = ENGINES[process.env.ROUTER_ENGINE ?? policy.engine] ?? ENGINES.rules;
  fs.mkdirSync(TRACE_DIR, { recursive: true });
  const traceFile = path.join(TRACE_DIR, `decisions-${TASK_ID}.jsonl`);
  const write = (rec: object) => fs.appendFileSync(traceFile, JSON.stringify({ ts: new Date().toISOString(), task_id: TASK_ID, ...rec }) + "\n");

  // ---- session state ----
  let tier: Tier = policy.start_on;
  let steppedUp = false; // current tier running at its effort_stepped_up level
  let pinned: Tier | null = process.env.ROUTER_OFF ? (process.env.ROUTER_OFF as Tier) : null;
  let started = false;
  let turn = 0;
  let switches = 0;
  let turnsSinceSwitch = 99;
  let spentUsd = 0;
  let calmTurns = 0;
  let turnsWithoutProgress = 0;
  let testsFailing = false;
  const editsPerFile = new Map<string, number>();
  const touched = new Set<string>();
  const cache: Record<Tier, CacheState> = { cheap: { lastCallAt: 0, cachedPrefixTokens: 0 }, strong: { lastCallAt: 0, cachedPrefixTokens: 0 } };
  const thinkingItemsBy: Record<Tier, number> = { cheap: 0, strong: 0 };
  // per-turn scratch
  let turnFailedCmd = false;
  let turnNewChars = 0;
  let turnProgress = false;
  let requestStartedAt = 0;
  let modelAtRequest = "";
  // the decision that governs the next call; flushed with that call's actual usage
  let pending: any = null;
  const recent: string[] = [];
  const totals = {
    calls: 0, latenciesMs: [] as number[],
    byTier: { cheap: { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, usd: 0 }, strong: { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, usd: 0 } },
    stayOnStrongUsd: 0,
  };

  const tierOf = (provider?: string, id?: string): Tier | null => {
    for (const t of ["cheap", "strong"] as Tier[]) if (policy.models[t].provider === provider && policy.models[t].id === id) return t;
    return null;
  };

  const effortOf = (t: Tier, up: boolean) => (up ? policy.models[t].effort_stepped_up : policy.models[t].effort);

  async function applyTier(t: Tier, ctx: any, up = false): Promise<boolean> {
    const m = policy.models[t];
    const model = ctx.modelRegistry.find(m.provider, m.id);
    if (!model) { write({ kind: "error", error: `model not found: ${m.provider}/${m.id}` }); return false; }
    const same = ctx.model && ctx.model.provider === m.provider && ctx.model.id === m.id;
    const ok = same ? true : await pi.setModel(model);
    if (ok) pi.setThinkingLevel(effortOf(t, up) as any);
    else write({ kind: "error", error: `setModel refused (no credentials?): ${m.provider}/${m.id}` });
    return ok;
  }

  function flushPending(actual: object | null) {
    if (!pending) return;
    write({ ...pending, actual });
    pending = null;
  }

  // ---- first call: start model ----
  pi.on("before_agent_start", async (_e, ctx) => {
    if (started) return;
    started = true;
    const t = pinned ?? policy.start_on;
    const ok = await applyTier(t, ctx);
    tier = t;
    pending = {
      kind: "decision", level: "session", decision_index: 0, for_call: 1, engine: engine.name, policy_version: policy.policy_version,
      engine_input: null, engine_output: null, rule_fired: pinned ? "off_switch_pinned" : "start_on",
      decided_tier: t, decided_model: `${policy.models[t].provider}/${policy.models[t].id}`, effort: policy.models[t].effort,
      previous_model: null, switched: false, estimate: null, set_model_ok: ok,
      explanation: pinned ? `routing off; pinned to ${t}` : `policy start_on = ${t}`,
    };
    write({ kind: "plugin_loaded", plugin: "copper-route", policy: POLICY_PATH, policy_version: policy.policy_version, engine: engine.name, pi_version: process.env.PI_VERSION ?? "see README" });
  });

  // ---- observe the request actually sent (requirement 9: does setModel apply at the next call?) ----
  pi.on("before_provider_request", (_e, ctx: any) => {
    requestStartedAt = Date.now();
    modelAtRequest = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "unknown";
  });

  pi.on("tool_execution_end", (e: any) => {
    const text = (e.result?.content ?? []).map((c: any) => c.text ?? "").join("\n");
    turnNewChars += text.length;
    if (e.toolName === "bash") {
      const code = e.result?.structuredContent?.exit_code;
      if (e.isError || (typeof code === "number" && code !== 0)) turnFailedCmd = true;
      if (TEST_FAIL.test(text)) testsFailing = true;
      else if (TEST_PASS.test(text)) { testsFailing = false; turnProgress = true; }
    }
    if ((e.toolName === "edit" || e.toolName === "write") && !e.isError) turnProgress = true;
  });

  pi.on("session_compact", () => {
    // Compaction rewrites the prefix: every model's cache is now useless. Treat it as a cache reset.
    cache.cheap = { lastCallAt: 0, cachedPrefixTokens: 0 };
    cache.strong = { lastCallAt: 0, cachedPrefixTokens: 0 };
    write({ kind: "cache_reset", reason: "compaction", turn });
  });

  // ---- after each model call: record usage, decide the next model ----
  pi.on("turn_end", async (e: any, ctx: any) => {
    turn += 1;
    turnsSinceSwitch += 1;
    const msg = e.message ?? {};
    const answered = tierOf(msg.provider, msg.model);
    const u: Usage = { input: msg.usage?.input ?? 0, output: msg.usage?.output ?? 0, cacheRead: msg.usage?.cacheRead ?? 0, cacheWrite: msg.usage?.cacheWrite ?? 0 };
    const latencyMs = requestStartedAt ? Date.now() - requestStartedAt : null;

    // paths the agent touched (for floors and same-file edits), from the tool calls in this message
    for (const c of msg.content ?? []) {
      if (c.type === "thinking" || c.thoughtSignature || c.textSignature) if (answered) thinkingItemsBy[answered] += 1;
      if (c.type !== "toolCall") continue;
      const p = c.arguments?.path ?? c.arguments?.file_path;
      if (typeof p === "string") {
        touched.add(p);
        if (c.name === "edit" || c.name === "write") editsPerFile.set(p, (editsPerFile.get(p) ?? 0) + 1);
      }
      const cmd = c.arguments?.command;
      if (typeof cmd === "string") for (const f of policy.minimum_tier_for_paths) if (cmd.includes(f.path_contains)) touched.add(`(bash) ${f.path_contains}`);
    }

    // actual cost of this call at reference prices
    let callUsd = 0;
    if (answered) {
      const m = policy.models[answered];
      callUsd = callCost(m, u.cacheRead, u.input + u.cacheWrite, u.output);
      const b = totals.byTier[answered];
      b.calls++; b.input += u.input; b.cacheRead += u.cacheRead; b.cacheWrite += u.cacheWrite; b.output += u.output; b.usd += callUsd;
      cache[answered] = { lastCallAt: Date.now(), cachedPrefixTokens: u.input + u.cacheRead + u.cacheWrite + u.output };
    }
    totals.stayOnStrongUsd += callCost(policy.models.strong, u.cacheRead, u.input + u.cacheWrite, u.output);
    totals.calls++;
    if (latencyMs !== null) totals.latenciesMs.push(latencyMs);
    spentUsd += callUsd;

    flushPending({
      model_requested: modelAtRequest, model_reported: `${msg.provider}/${msg.model}`, tier_reported: answered,
      set_model_took_effect_at_this_call: pending ? modelAtRequest === pending.decided_model && `${msg.provider}/${msg.model}` === pending.decided_model : null,
      usage: u, uncached_input: u.input + u.cacheWrite, cached_input: u.cacheRead,
      reference_cost_usd: round6(callUsd), latency_ms: latencyMs, stop_reason: msg.stopReason ?? null, error: msg.errorMessage ?? null,
    });

    // update run signals
    const failedNow = turnFailedCmd || testsFailing;
    calmTurns = failedNow ? 0 : calmTurns + 1;
    turnsWithoutProgress = turnProgress ? 0 : turnsWithoutProgress + 1;
    const features: Features = {
      turn, currentTier: tier, lastCommandFailed: turnFailedCmd, testsFailing,
      maxSameFileEdits: Math.max(0, ...editsPerFile.values()), turnsWithoutProgress, calmTurns,
    };
    const prefixTokens = u.input + u.cacheRead + u.cacheWrite + u.output;
    const newTokens = Math.round(turnNewChars / 4);
    turnFailedCmd = false; turnNewChars = 0; turnProgress = false;

    // engine suggests
    const suggestion = engine.suggest(features, policy.step_up_signals, policy.step_down);
    const target: Tier = suggestion.tier === tier ? (tier === "cheap" ? "strong" : "cheap") : suggestion.tier;
    const avgOut = totals.calls ? Math.round((totals.byTier.cheap.output + totals.byTier.strong.output) / totals.calls) : 500;
    // price stay vs switch on every turn (so the trace always shows what the alternative would have cost)
    const estimate: Estimate = estimateSwitch({
      now: Date.now(), prefixTokens, newTokens, expectedOutputTokens: avgOut,
      current: policy.models[tier], currentCache: cache[tier], target: policy.models[target], targetCache: cache[target],
      horizonTurns: policy.step_down.savings_horizon_turns,
    });

    // policy decides
    const decision = decide(policy, {
      suggestion, currentTier: tier, touchedPaths: [...touched], spentUsd, turnsSinceSwitch, switchesSoFar: switches,
      estimate: suggestion.tier !== tier ? estimate : null, pinned, steppedUp, calmTurns,
    });

    const previous = tier;
    const previousEffort = effortOf(tier, steppedUp);
    const switched = decision.tier !== tier;
    const effortChanged = !switched && decision.steppedUp !== steppedUp;
    let ok = true;
    if (switched || effortChanged) {
      ok = await applyTier(decision.tier, ctx, decision.steppedUp);
      if (ok) {
        if (switched) { tier = decision.tier; switches++; turnsSinceSwitch = 0; }
        steppedUp = decision.steppedUp;
      }
    }
    const lost = switched
      ? [`${thinkingItemsBy[previous]} reasoning item(s)/signatures from ${previous} (Pi drops another model's thinking blocks)`, "provider-specific tool-call/thought formats", `${previous}'s warm prompt cache`]
      : [];
    pending = {
      kind: "decision", level: "session", decision_index: turn, for_call: turn + 1, engine: engine.name, policy_version: policy.policy_version,
      engine_input: features, engine_output: suggestion, rule_fired: decision.rule,
      decided_tier: tier, decided_model: `${policy.models[tier].provider}/${policy.models[tier].id}`, effort: effortOf(tier, steppedUp),
      previous_model: `${policy.models[previous].provider}/${policy.models[previous].id}`, previous_effort: previousEffort,
      switched: switched && ok, effort_changed: effortChanged && ok,
      estimate: { ...estimate, compared: `${previous} (stay) vs ${target} (switch)` }, context_lost_on_switch: lost,
      spent_so_far_usd: round6(spentUsd), set_model_ok: ok, explanation: decision.explanation,
    };
    recent.push(
      `turn ${turn}: ${switched ? `switched ${previous} -> ${tier}` : effortChanged ? `stayed on ${tier}, effort ${previousEffort} -> ${effortOf(tier, steppedUp)}` : `stayed on ${tier}`} [${decision.rule}] ${decision.explanation}. ` +
        `Next call estimate: stay $${estimate.stayCostUsd} vs switch $${estimate.switchCostUsd} (estimate).`,
    );
    if (recent.length > 20) recent.shift();
  });

  // ---- end of task: flush and write the receipt ----
  pi.on("agent_settled", (e: any) => {
    flushPending(null);
    const all = totals.byTier;
    const cachedIn = all.cheap.cacheRead + all.strong.cacheRead;
    const uncachedIn = all.cheap.input + all.cheap.cacheWrite + all.strong.input + all.strong.cacheWrite;
    const cost = (k: "cached" | "uncached" | "output") =>
      round6((["cheap", "strong"] as Tier[]).reduce((s, t) => {
        const m = policy.models[t], b = all[t];
        return s + (k === "cached" ? b.cacheRead * m.price_cache_read : k === "uncached" ? (b.input + b.cacheWrite) * m.price_input : b.output * m.price_output) / 1e6;
      }, 0));
    const lat = [...totals.latenciesMs].sort((a, b) => a - b);
    const receipt = {
      kind: "receipt", engine: engine.name, policy_version: policy.policy_version, aborted: !!e.aborted,
      calls: totals.calls, model_mix: { cheap: all.cheap.calls, strong: all.strong.calls }, switches,
      reference_cost_usd: { cached_input: cost("cached"), uncached_input: cost("uncached"), output: cost("output"), total: round6(spentUsd) },
      actual_spend_usd: 0,
      cache_hit_rate: cachedIn + uncachedIn ? round6(cachedIn / (cachedIn + uncachedIn)) : 0,
      median_latency_ms: lat.length ? lat[Math.floor(lat.length / 2)] : null,
      estimated_cost_if_stayed_on_config_A_model_usd: round6(totals.stayOnStrongUsd),
      estimate_note: "ESTIMATE: re-prices the same tokens and cache hits at the strong model's prices; a pinned run would take a different path.",
    };
    write(receipt);
    fs.writeFileSync(path.join(TRACE_DIR, `receipt-${TASK_ID}.json`), JSON.stringify(receipt, null, 2));
  });

  // ---- /route: explain, switch off (pin), switch on ----
  pi.registerCommand("route", {
    description: "copper-route: '/route' explains recent decisions; '/route off [cheap|strong]' pins one model; '/route on' resumes routing",
    handler: async (args: string, ctx: any) => {
      const [cmd, arg] = args.trim().split(/\s+/);
      if (cmd === "off") {
        pinned = arg === "cheap" || arg === "strong" ? arg : tier;
        await applyTier(pinned, ctx);
        tier = pinned; steppedUp = false;
        write({ kind: "off_switch", pinned, turn });
        ctx.ui.notify(`copper-route OFF: pinned to ${pinned} (${policy.models[pinned].provider}/${policy.models[pinned].id})`, "info");
        return;
      }
      if (cmd === "on") { pinned = null; write({ kind: "on_switch", turn }); ctx.ui.notify("copper-route ON: routing resumed", "info"); return; }
      const lines = recent.slice(-8);
      ctx.ui.notify(
        [`copper-route (${engine.name} engine, policy ${policy.policy_version}) on ${tier}${pinned ? " [PINNED]" : ""}.`,
          `Reference spend so far: $${spentUsd.toFixed(4)} of $${policy.cost_ceiling_usd_per_task} ceiling; ${switches} switch(es).`,
          ...(lines.length ? lines : ["no decisions yet"])].join("\n"),
        "info",
      );
    },
  });

  // ---- level 2: sub-tasks in a fresh context ----
  registerSubtaskTool(pi, { policy, write, getTouched: () => [...touched], getSpent: () => spentUsd, addSpent: (x: number) => { spentUsd += x; } });
}
