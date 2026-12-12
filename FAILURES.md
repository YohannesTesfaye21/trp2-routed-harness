# Failures

Every plugin failure we found in this week's runs, each matched to an interim scenario (INC-01/02/03) where one fits. Then the predictions are scored.

Runs examined: the 5 held-out Best runs of attempt 2 (policy 1.4.0, `runs/heldout/Best/`, traces copied to `traces/heldout/<task>.jsonl`), the aborted attempt 1 (policy 1.3.0, `runs/heldout-attempt1-aborted/`), and the tuning runs (`runs/tuning/`, `traces/tuning/`). Configs A and B run without the plugin, so their failures are not plugin failures; they appear only where they help to explain one.

How to read a trace line: line 1 is `plugin_loaded`; line *k* + 2 is decision *k* (`decision_index`), which governs call *k* + 1 and carries that call's provider-reported usage in `actual`; the last line is the receipt.

## F-1. Best never steps down: the "no progress" signal latches on during exploration (plugin flaw, not predicted)

- **First symptom:** Best's receipts show `model_mix: {cheap: 0, strong: N}` and `switches: 0` on all 5 tasks. RESULTS.md: Best 0 switches, 90 of 90 calls on Kimi.
- **Key clue:** in every task, decision 4 fires `step_up_effort` (medium → high) while no command has failed and no test has run: `engine_input` = `{lastCommandFailed: false, testsFailing: false, maxSameFileEdits: 0, turnsWithoutProgress: 4, calmTurns: 4}` (`traces/heldout/*.jsonl` line 6, all five files).
- **Evidence that it then blocks step-down:** `traces/heldout/nesquena__hermes-webui-330_interface.jsonl` lines 7–18 (decisions 5–16). `calmTurns` rises from 5 to 16, above the step-down threshold of 5, yet every decision is `engine_stay`. Over the same lines `turnsWithoutProgress` rises from 5 to 16. The same pattern appears in `sigma67__ytmusicapi-909_interface.jsonl` lines 7–15 (calm 5–13) and `olofk__fusesoc-776_interface.jsonl` lines 7–12 (calm 5–10).
- **Root cause:** two counters disagree. `calmTurns` counts turns with no failure. `turnsWithoutProgress` counts turns since the last file edit or passing test (`extension/index.ts` lines 178–179). The rules engine checks firing signals **before** the calm rule (`extension/engines.ts` lines 47 and 51–60): `turnsWithoutProgress ≥ 4` is a firing signal, so the engine answers "strong, struggling" every turn. The calm rule is never reached. While the agent reads code, no turn counts as progress, so the signal turns on at turn 4 and stays on until the first edit. In hermes-webui and pyinfra no edit was recorded during the whole run (`maxSameFileEdits: 0`). The one edit in fusesoc (line 16, decision 14) reset the counter, but test failures followed straight away.
- **The economics said "step down" almost every turn.** The switch-cost estimate is computed on every decision even when nobody asks for a switch. In 81 of the 90 held-out Best decisions it says a step-down to cheap would pay (premium below the 3-turn savings, and in all 81 the premium is even negative). Example: hermes line 8 (decision 6): stay $0.008835, switch $0.001958, premium −$0.006876, savings $0.023929. The engine never asked, so `policy.decide()` never reached the premium check.
- **I knew half of this.** KNOWN_GAPS 11 said "a careful exploration phase can trip the signal on strong (it only raises effort there)". The second half was wrong: it also stops every step-down, because "struggling" outranks "calm".
- **Fix (not applied: the plugin is frozen after the draw):** count a turn that reads a file not seen before as progress, and stop treating "no progress" as struggling unless it comes with a failure signal. Or check the calm rule first when nothing has *failed*. Test it by replaying the five held-out traces offline through `decide()`: hermes should step down at decision 5.
- **Interim scenario:** none fits. It is not INC-02: every call ran on the model that was decided for it. The decision itself was the problem.

## F-2. Provider errors count as turns (plugin flaw, not predicted)

- **Symptom:** `traces/heldout/copier-org__copier-2646.jsonl` lines 2–5. Calls 1–4 all ended in a NVIDIA 503 with 0 tokens, so the agent never ran a tool. Yet `turnsWithoutProgress` went 1, 2, 3, 4, and decision 4 (line 6) raised effort to high, "because the agent is making no progress", before the agent had done anything.
- **Root cause:** `turn_end` updates every run signal on every assistant message, including messages with `stopReason: "error"` (`extension/index.ts` lines 177–179). An error turn is neither calm nor stuck: it is the provider failing.
- **Effect:** errors made F-1 trip sooner. 53 of Best's 90 calls ended in an error. They also inflate `calmTurns`.
- **Fix (not applied):** skip signal updates when the message ended in an error, and treat repeated provider errors as a separate signal (see F-3).

## F-3. No fallback when the strong model's provider is overloaded (design gap; Pi ended the run, not the plugin)

- **Symptom:** in 4 of 5 Best runs (and 3 of 5 A runs) Pi's auto-retry failed 3 times on `503 queue max_wait_ms limit reached`, and Pi ended the session (`auto_retry_end success:false` in each run's `agent/pi.txt`). On copier-2646 Best never produced a token.
- **Why it is a plugin gap:** the cheap model on the same service answered every one of its 130 calls without an error (config B) during the same window. A router that saw "strong is failing to answer" could have sent the next call to cheap. copper-route has no availability signal, and the latency target is reported but not enforced (KNOWN_GAPS 12).
- **Not counted as a plugin-caused failure in the scoring below:** the plugin did not cause the 503s. It just had no rule for them.

## Scenario outcomes

| # | Scenario symptom | Looked for | Outcome, attempt 2 (1.4.0) | Outcome, attempt 1 + tuning (1.3.0) |
|---|---|---|---|---|
| INC-01 | Repeated switches whose cost the estimate under-predicts | `switched: true` records; estimate vs `actual.reference_cost_usd` of the next call | **0**: no switch in any held-out Best run (all `switched: false`) | **0**: attempt 1's Best run made 5 Gemini calls and no switch; the tuning run made 1 switch (cannot flap) |
| INC-02 | Served model ≠ decided model, or a call below its floor | `actual.set_model_took_effect_at_this_call`, `model_reported`; floor rules | **0**: `true` on all 90 checked calls; `model_reported` = `model_requested` on all 95; no `auth/` or `payments/` path touched | **0**: `true` on every call in the tuning traces |
| INC-03 | Cached tokens counted twice, or billed at the full input rate | Kimi `cacheRead`; receipt vs independent recount | **0**: Kimi reported cache reads (e.g. fusesoc call 15: 20K cached, 0K uncached), so cached input was priced at the cache rate. The receipt's total for fusesoc ($0.065145) matches the recount from Pi's session file in RESULTS.md ($0.0651). | **0** |

## Brier scores

Brier = mean over the three scenarios of (P − outcome)².

**Attempt 2, policy 1.4.0 table (the one that applies to the held-out runs):**
(0.30 − 0)² + (0.05 − 0)² + (0.15 − 0)² = 0.0900 + 0.0025 + 0.0225 = 0.1150; ÷ 3 = **0.0383**.

**Policy 1.3.0 table (attempt 1 + tuning):**
(0.05 − 0)² + (0.10 − 0)² + (0.10 − 0)² = 0.0025 + 0.0100 + 0.0100 = 0.0225; ÷ 3 = **0.0075**.

### What the scores hide

- **The low score does not show good forecasting.** No scenario happened, so a forecaster who wrote 0 for everything would score 0, better than mine. INC-01 could not happen because F-1 meant there was never a first switch, let alone repeated ones. Its 0 outcome says little about the switch-cost estimator: it was computed on every decision, but it never governed a real switch, so we have no estimate-vs-actual pair to check.
- **The biggest miss is a failure I did not list.** F-1 decided the whole Best result, and it is none of my three scenarios. A Brier score covers only the scenarios on the list.
- **INC-01 at 0.30 rested on a wrong premise.** I reasoned that NVIDIA never caches Kimi, so a switch back to Kimi would be under-priced. The held-out runs show Kimi does cache once the prefix grows (RESULTS.md, note 7). The tuning sessions were too short to show it.
- **INC-03 at 0.15** came from the same premise ("cacheRead = 0 might be a renamed field"). The answer was "the prefix was too short", not "the field is renamed".
