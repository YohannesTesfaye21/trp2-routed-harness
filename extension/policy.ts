// The policy DECIDES. It takes the engine's suggestion and applies the policy file's rules in a fixed order.
// The first rule that applies wins, and its name is logged as rule_fired.
// Nothing in the task text is read here: floors come only from file paths the agent actually touched.

import * as fs from "node:fs";
import type { Suggestion, Tier } from "./engines.ts";
import type { Estimate, ModelPrice } from "./economics.ts";

export interface ModelEntry extends ModelPrice {
  provider: string;
  id: string;
  reference_listing: string;
  tier: number;
  effort: string;
  effort_stepped_up: string;
}

export interface Policy {
  policy_version: string;
  models: Record<Tier, ModelEntry>;
  start_on: Tier;
  cost_ceiling_usd_per_task: number;
  latency_target_seconds_per_call: number;
  minimum_tier_for_paths: { path_contains: string; minimum: Tier }[];
  step_up_signals: { failed_command: boolean; failing_tests: boolean; same_file_edited_times: number; turns_without_progress: number };
  step_down: { calm_turns_required: number; only_if_switch_premium_below_savings: boolean; savings_horizon_turns: number; blocked_after_touching_floor_paths: boolean };
  no_switch: { minimum_turns_between_switches: number; maximum_switches_per_task: number };
  provider_constraints: { no_mid_task_switch_into_strong: boolean; why: string };
  engine: string;
}

export function loadPolicy(path: string): Policy {
  const p = JSON.parse(fs.readFileSync(path, "utf8")) as Policy;
  for (const t of ["cheap", "strong"] as Tier[]) if (!p.models?.[t]) throw new Error(`policy: models.${t} missing`);
  return p;
}

export interface DecisionInput {
  suggestion: Suggestion;
  currentTier: Tier;
  touchedPaths: string[];
  spentUsd: number;
  turnsSinceSwitch: number;
  switchesSoFar: number;
  estimate: Estimate | null; // null when the suggestion is "stay"
  pinned: Tier | null; // set by /route off
  steppedUp: boolean; // is the current tier already at its stepped-up effort?
  calmTurns: number; // consecutive turns with no failure signal
}

export interface Decision {
  tier: Tier;
  steppedUp: boolean; // true -> use the tier's effort_stepped_up instead of its default effort
  rule: string; // which rule fired
  explanation: string; // plain words for /route
}

const rank = (t: Tier) => (t === "strong" ? 2 : 1);

export function decide(p: Policy, d: DecisionInput): Decision {
  const cur = d.currentTier;
  const same = (rule: string, explanation: string, steppedUp = d.steppedUp): Decision => ({ tier: cur, steppedUp, rule, explanation });

  // 1. Off switch: routing disabled, one model pinned at its default effort.
  if (d.pinned) return { tier: d.pinned, steppedUp: false, rule: "off_switch_pinned", explanation: `routing is off; pinned to ${d.pinned}` };

  // 2. Floors for sensitive paths. Nothing below this line can go under a floor.
  //    A floor always requests the minimum tier, even mid-task (it may then hit the provider constraint; that is logged).
  const floorHits = p.minimum_tier_for_paths.filter((f) => d.touchedPaths.some((x) => x.includes(f.path_contains)));
  for (const f of floorHits) {
    if (rank(cur) < rank(f.minimum)) {
      const hit = d.touchedPaths.find((x) => x.includes(f.path_contains));
      return { tier: f.minimum, steppedUp: false, rule: `floor:${f.path_contains}`, explanation: `${hit} is under ${f.path_contains}; the policy requires at least ${f.minimum}` };
    }
  }
  const wantsDown = rank(d.suggestion.tier) < rank(cur);
  const wantsUp = rank(d.suggestion.tier) > rank(cur) || d.suggestion.struggling;
  if (wantsDown && floorHits.length && p.step_down.blocked_after_touching_floor_paths) {
    return same(`floor_blocks_step_down:${floorHits[0].path_contains}`, `a ${floorHits[0].path_contains} path was touched; no step-down below ${floorHits[0].minimum} for the rest of the task`);
  }

  // 3. Cost ceiling: once the task's reference spend reaches the ceiling, no more strong calls and no extra effort.
  if (d.spentUsd >= p.cost_ceiling_usd_per_task && (wantsUp || cur === "strong")) {
    if (cur === "strong") return { tier: "cheap", steppedUp: false, rule: "cost_ceiling", explanation: `task reference spend $${d.spentUsd.toFixed(4)} reached the $${p.cost_ceiling_usd_per_task} ceiling; moving to cheap` };
    return same("cost_ceiling", `task reference spend $${d.spentUsd.toFixed(4)} reached the $${p.cost_ceiling_usd_per_task} ceiling; no step-up`, false);
  }

  // 4. Step-up.
  if (wantsUp) {
    // 4a. cheap -> strong model switch, when the provider allows re-entering strong mid-task.
    //     The no-switch rules (dwell, max switches) still apply; if they block, raise effort instead.
    if (cur === "cheap" && !p.provider_constraints.no_mid_task_switch_into_strong) {
      const blocked =
        d.turnsSinceSwitch < p.no_switch.minimum_turns_between_switches ? "no_switch_min_dwell" :
        d.switchesSoFar >= p.no_switch.maximum_switches_per_task ? "no_switch_max_switches" : null;
      if (!blocked) return { tier: "strong", steppedUp: false, rule: "step_up", explanation: d.suggestion.reason };
      if (!d.steppedUp) return same("step_up_effort", `${d.suggestion.reason}; switch blocked by ${blocked}, raising cheap to ${p.models.cheap.effort_stepped_up} effort`, true);
      return same(blocked, `${d.suggestion.reason}; switch blocked by ${blocked} and cheap already at raised effort`);
    }
    // 4b. Provider constraint: no mid-task switch INTO strong. Step up by effort on the current model instead.
    if (cur === "cheap" && p.provider_constraints.no_mid_task_switch_into_strong) {
      if (d.steppedUp) return same("step_up_effort_already_max", `${d.suggestion.reason}; cheap is already at ${p.models.cheap.effort_stepped_up} effort and strong cannot be re-entered mid-task (provider constraint); hard parts can go to a strong sub-task`);
      return same("step_up_effort", `${d.suggestion.reason}; raising cheap to ${p.models.cheap.effort_stepped_up} effort (strong cannot be re-entered mid-task: provider constraint)`, true);
    }
    if (cur === "strong") {
      if (d.steppedUp) return same("engine_stay", `${d.suggestion.reason}; strong already at ${p.models.strong.effort_stepped_up} effort`);
      return same("step_up_effort", `${d.suggestion.reason}; raising strong to ${p.models.strong.effort_stepped_up} effort`, true);
    }
  }

  if (!wantsDown) {
    // Effort step-down: after enough calm turns, go back to the tier's default effort (cheaper, same cache).
    if (d.steppedUp && d.calmTurns >= p.step_down.calm_turns_required) {
      return same("effort_step_down", `${d.calmTurns} calm turns; back to ${p.models[cur].effort} effort`, false);
    }
    return same("engine_stay", d.suggestion.reason);
  }

  // 5. No-switch rules: dwell time and a cap on switches (stops flapping).
  if (d.turnsSinceSwitch < p.no_switch.minimum_turns_between_switches) {
    return same("no_switch_min_dwell", `only ${d.turnsSinceSwitch} turn(s) since the last switch; minimum is ${p.no_switch.minimum_turns_between_switches}`);
  }
  if (d.switchesSoFar >= p.no_switch.maximum_switches_per_task) return same("no_switch_max_switches", `already ${d.switchesSoFar} switches this task`);

  // 6. Step-down must pay for itself: next-call premium must be below the savings over the horizon.
  if (p.step_down.only_if_switch_premium_below_savings && d.estimate && d.estimate.premiumUsd >= d.estimate.savingsOverHorizonUsd) {
    return same("step_down_blocked_premium", `stepping down would cost $${d.estimate.premiumUsd} extra on the next call but save only $${d.estimate.savingsOverHorizonUsd} over ${p.step_down.savings_horizon_turns} turns`);
  }
  return { tier: d.suggestion.tier, steppedUp: false, rule: "step_down", explanation: `${d.suggestion.reason}; premium $${d.estimate?.premiumUsd} < savings $${d.estimate?.savingsOverHorizonUsd}` };
}
