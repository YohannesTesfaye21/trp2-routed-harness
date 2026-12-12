# Claims

Every claim the write-up makes, with how sure we are and the file that backs it. **High** = observed directly and checked in more than one place. **Medium** = observed, but on few samples or by one method. **Low** = inferred or estimated. Nothing below goes beyond "on these runs" (KNOWN_GAPS 1: n = 1 per task and config).

## What the plugin does

| # | Claim | Confidence | Evidence |
|---|---|---|---|
| C1 | The plugin loads in Harbor and makes a recorded decision before every LLM call in Best. | High | `traces/heldout/*.jsonl`: line 1 `plugin_loaded`, then one `decision` record before each call (decision *k* governs call *k* + 1) |
| C2 | A model change decided at `turn_end` takes effect at the very next LLM call. | High | `set_model_took_effect_at_this_call: true` on all 90 checked held-out calls and on every tuning call; switch tests `traces/tuning/decisions-switch-into-kimi.jsonl` (decision 4), `decisions-step-down-kimi.jsonl` |
| C3 | Routing works in both directions with policy 1.4.0's models: Lightning → Kimi on a failure, Kimi → Lightning after calm turns. | Medium | Tuning only: `traces/tuning/decisions-switch-into-kimi.jsonl`, `decisions-step-down-kimi.jsonl` (forced test policies). **Not seen in the held-out runs** (C9) |
| C4 | Floors hold: no engine answer can route a call below the floor for `auth/` or `payments/`. | Medium | `tests/policy.test.ts` (floor tests pass against the real policy file). No held-out task touched a floor path, so this was not exercised live |
| C5 | Two engines share one interface. Neither uses an LLM, and the policy chooses between them without code changes. | High | `extension/engines.ts`, `tests/policy.test.ts` ("rules vs score engines"). Only the rules engine was run on held-out tasks (KNOWN_GAPS 13) |
| C6 | The sub-task level works: a child Pi process gets only a written spec, runs on the model the policy picks, and is logged. | Medium | One live test: `traces/tuning/decisions-subtask-test.jsonl`. The held-out agent never called it |
| C7 | The off switch pins one model. | High | `ROUTER_OFF` path in `policy.ts` (`off_switch_pinned`) + test; `/route off` tested in RPC mode, `traces/tuning/route-command-rpc-output.txt` |
| C8 | Usage is counted once: cached input at the cache price, the rest at the input price. | High | Receipt total for fusesoc $0.065145 = the independent recount from Pi's session in RESULTS.md ($0.0651); FAILURES.md INC-03 |

## What happened on the held-out tasks

| # | Claim | Confidence | Evidence |
|---|---|---|---|
| C9 | Best never routed to the cheap model: 0 switches, 90 of 90 calls on Kimi. | High | Five receipts (`model_mix.cheap: 0`), RESULTS.md summary |
| C10 | The cause is the "no progress" signal firing during exploration and outranking the calm rule. | High | FAILURES.md F-1; `traces/heldout/nesquena__hermes-webui-330_interface.jsonl` lines 7–18 (calm 5–16, all `engine_stay`), `extension/engines.ts` lines 55–60 |
| C11 | Best passed 1 of 5 tasks, A passed 2, B passed 0. | High | `result.json` rewards, RESULTS.md |
| C12 | Best did worse than A: fewer passes, about 1.8× the cost per passed task ($0.3131 vs $0.1721), longer median wall-clock. | High for the figures; **Low** for any cause | RESULTS.md. Same model on both; the difference is one task, with effort and provider errors as possible causes and n = 1 |
| C13 | Provider overload, not the plugin, ended most A and Best runs. | High | `auto_retry_end success:false` in `agent/pi.txt`: 3 of 5 A runs, 4 of 5 Best runs; RESULTS.md "How each run ended" |
| C14 | The cheap model alone (B) is about 9× cheaper per run but solved nothing within 25 turns. | High for these runs | RESULTS.md: $0.0379 vs $0.3442 in total; 5 of 5 B runs hit the turn cap |
| C15 | The switch-cost estimate said a step-down would pay in 81 of 90 Best decisions. | High that the estimate said so; **Low** that it would have saved that much | FAILURES.md F-1. The estimate never governed a real switch, so it was never checked against a billed call |
| C16 | Routed savings demonstrated this week: **$0** (actual spend $0, all reference cost). | High | Receipts: "cost if stayed on config A's model" = Best's own cost on every task |

## Predictions

| # | Claim | Confidence | Evidence |
|---|---|---|---|
| C17 | PREDICTIONS.md was committed before the first held-out run, for both attempts. | High | Commits `ffdb2c4` (tag `frozen-before-heldout`) and `7fc630f` (tag `frozen-attempt2`) come before the first file in `runs/heldout-attempt1-aborted/` and `runs/heldout/` |
| C18 | Brier score 0.0383 (1.4.0 table) and 0.0075 (1.3.0 table). | High for the arithmetic | FAILURES.md. The scores flatter the forecast: the main failure (F-1) was not on the list |
