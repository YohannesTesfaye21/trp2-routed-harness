// Decision engines. An engine only SUGGESTS a tier; the policy (policy.ts) decides.
// Both engines use no LLM: they read session features computed from Pi's own events.
// Swap engines by changing "engine" in policy/policy.json. The policy code does not change.

export type Tier = "cheap" | "strong";

/** What the engines see. Every field comes from Pi events (tool results, edits, usage). */
export interface Features {
  turn: number;
  currentTier: Tier;
  lastCommandFailed: boolean; // a bash call in the last turn exited non-zero
  testsFailing: boolean; // last test-like output showed failures
  maxSameFileEdits: number; // most edits to one file so far
  turnsWithoutProgress: number; // turns since the last successful edit or passing test
  calmTurns: number; // consecutive turns with no failure signal
}

export interface Suggestion {
  tier: Tier;
  struggling: boolean; // the engine sees a step-up signal (used to step up effort when the tier cannot change)
  confidence: number; // 0..1
  reason: string; // plain words, shown by /route
}

export interface SignalLimits {
  failed_command: boolean;
  failing_tests: boolean;
  same_file_edited_times: number;
  turns_without_progress: number;
}

export interface StepDownRule {
  calm_turns_required: number;
}

export interface Engine {
  name: string;
  suggest(f: Features, limits: SignalLimits, stepDown: StepDownRule): Suggestion;
}

/** Which step-up signals are firing right now, by name. Shared by both engines. */
export function firingSignals(f: Features, limits: SignalLimits): string[] {
  const s: string[] = [];
  if (limits.failed_command && f.lastCommandFailed) s.push("failed_command");
  if (limits.failing_tests && f.testsFailing) s.push("failing_tests");
  if (f.maxSameFileEdits >= limits.same_file_edited_times) s.push(`same_file_edited_${f.maxSameFileEdits}x`);
  if (f.turnsWithoutProgress >= limits.turns_without_progress) s.push(`no_progress_${f.turnsWithoutProgress}_turns`);
  return s;
}

/** Engine 1: fixed if/then rules. Any firing signal -> strong. Enough calm turns -> cheap. Otherwise stay. */
export const rulesEngine: Engine = {
  name: "rules",
  suggest(f, limits, stepDown) {
    const firing = firingSignals(f, limits);
    if (firing.length > 0) {
      return { tier: "strong", struggling: true, confidence: firing.length >= 2 ? 0.9 : 0.7, reason: `step-up signal: ${firing.join(", ")}` };
    }
    if (f.currentTier === "strong" && f.calmTurns >= stepDown.calm_turns_required) {
      return { tier: "cheap", struggling: false, confidence: 0.6, reason: `${f.calmTurns} calm turns on the strong model` };
    }
    return { tier: f.currentTier, struggling: false, confidence: 0.5, reason: "no signal; stay" };
  },
};

/**
 * Engine 2: a weighted score of the same features (0 = calm, 1 = struggling); steps up at >= 0.50.
 * Difference from the rules engine: ONE failure is not enough (a failed command alone = 0.35). It needs
 * corroboration, e.g. failed command + 2 edits to one file + 3 turns without progress = 0.35+0.10+0.11 = 0.56.
 * So it switches less often than the rules engine. Weights are hand-set, not trained (see KNOWN_GAPS.md).
 */
export const scoreEngine: Engine = {
  name: "score",
  suggest(f, limits, stepDown) {
    const score =
      0.35 * (f.lastCommandFailed ? 1 : 0) +
      0.35 * (f.testsFailing ? 1 : 0) +
      0.15 * Math.min(1, f.maxSameFileEdits / limits.same_file_edited_times) +
      0.15 * Math.min(1, f.turnsWithoutProgress / limits.turns_without_progress);
    const s = Math.round(score * 100) / 100;
    if (s >= 0.5) return { tier: "strong", struggling: true, confidence: Math.min(1, s), reason: `struggle score ${s} >= 0.50` };
    if (f.currentTier === "strong" && s < 0.2 && f.calmTurns >= stepDown.calm_turns_required) {
      return { tier: "cheap", struggling: false, confidence: 1 - s, reason: `struggle score ${s} < 0.20 after ${f.calmTurns} calm turns` };
    }
    return { tier: f.currentTier, struggling: false, confidence: 0.5, reason: `struggle score ${s}; stay` };
  },
};

export const ENGINES: Record<string, Engine> = { rules: rulesEngine, score: scoreEngine };
