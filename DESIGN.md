# Design: copper-route

A Pi extension (`extension/`) that picks a model and an effort level for every LLM call, and for sub-tasks. Pi `@earendil-works/pi-coding-agent` 1.10.0. Policy 1.4.0: strong = Kimi K3.1 Pro, cheap = Nemotron 3.5 Lightning, both via NVIDIA build (free).

```
Pi events ──► features ──► engine.suggest() ──► estimateSwitch() ──► policy.decide() ──► pi.setModel / setThinkingLevel
 (tool results,   (engines.ts)   (rules | score)    (economics.ts)       (policy.ts +            │
  edits, usage)                                                           policy/policy.json)    ▼
                                         decision record (decisions-<task>.jsonl) ◄── usage reported for the call it governed
```

## Engines and their shared interface
Both engines implement `Engine.suggest(features, signalLimits, stepDownRule) → {tier, struggling, confidence, reason}` (`extension/engines.ts`). Neither uses an LLM. `features` come only from Pi events: last command failed (bash `exit_code ≠ 0`), tests failing (regex on test output), most edits to one file, turns without progress, calm turns, current tier.
- **rules**: any firing signal → strong/struggling; calm ≥ N on strong → cheap. One failure is enough.
  **Held-out finding (FAILURES.md, F-1):** "no progress for 4 turns" also fires during normal exploration and outranks the calm rule, so on the held-out tasks the rules engine never stepped down.
- **score**: weighted sum 0.35·failed + 0.35·tests + 0.15·edits/3 + 0.15·no-progress/4; ≥ 0.50 → struggling. One failure (0.35) is **not** enough; it needs corroboration. Weights are hand-set, not trained.

The engine is chosen by `"engine"` in the policy (or `ROUTER_ENGINE`). Swapping it changes no policy code. Floors and limits are applied **after** the engine answers (`policy.ts decide()`), so an engine cannot go below a floor (`tests/policy.test.ts`). **Jev was not used:** it needs a Vercel AI Gateway key, which costs money and breaks the course's $0 rule. Best = rules engine.

## Levels of routing and the context each receives
1. **Between LLM calls in a session.** Decided at `turn_end` for the next call. The model sees Pi's normal conversation; the plugin does **not** rewrite requests or context.
2. **Sub-tasks** (`routed_subtask` tool, `extension/subtask.ts`, adapted from Pi's `examples/extensions/subagent`). A fresh `pi --no-session` process gets **only** a written spec: goal, files, acceptance check. Policy: cheap by default, strong if the agent marks it hard or a file matches a floor, cheap once the ceiling is reached. This is the only place the plugin assembles context. Cost: the child's own calls; no warm cache, so the switch premium is 0.

## Switch-cost model (`extension/economics.ts`)
Before every decision both options are priced for the **next** call, with the reference prices from the policy:
- prefix P = last call's (uncached + cached + cache-write input + output) tokens; new tokens N = this turn's tool output chars ÷ 4; expected output O = average output so far.
- A model's cache is **warm** if that model answered within its `cache_ttl_seconds` (300 s); the cached part is min(P, what that model saw).
- cost(model) = cached × cache-read price + (P − cached + N) × input price + O × output price.
- **premium** = cost(switch target) − cost(stay). **Savings** = (warm-turn cost of current − warm-turn cost of target) × 3 turns.
- A step-down happens only if premium < savings. Step-ups change effort, not the model. The estimate and the provider-reported usage of the call it governed are both logged in the decision record.

Worked example (Gemini-style prices, cache read 5% of input): 60K-token prefix, warm on strong. Stay = 60K × $0.075/M = $0.0045; switch = 60K × $0.30/M = $0.018. The "cheaper" model costs 4× more on the next call; the switch pays only if later turns save more. After 300 s idle both caches are cold and the premium turns negative.
With policy 1.4.0's prices the picture flips: Kimi's cached input costs $0.18/M (71% of its input price), so stay = 60K × $0.18/M = $0.0108 while switch = 60K × $0.05/M = $0.003. **Stepping down is cheaper even from a warm cache**, and the premium check rarely blocks a step-down. Both cases are unit tests (`tests/policy.test.ts`).
Known weakness: "warm" means "answered within 300 s". In the held-out runs Kimi's cache hits on NVIDIA came and went (often 0 right after an error), so a switch back to Kimi can be priced as partly cached but billed uncached (predicted as INC-01; not observed, because no switch happened).

## What each switch loses
Logged as `context_lost_on_switch` in the decision record: (1) the previous model's reasoning: Pi drops another model's thinking blocks and thought signatures (`pi-ai transform-messages.js`); (2) provider-specific tool/reasoning formats; (3) the previous model's warm prompt cache.
**Found in testing (not in the docs we were given):** losing Gemini's thought signatures is not just a quality loss. Gemini 4 Hydrogen **rejects** the next request with HTTP 400 ("Function call is missing a thought_signature") when earlier tool calls in the same turn came from another model (`traces/tuning/decisions-req9-switch-test.jsonl`). Pi's Interactions-API path sends Google's skip sentinel, but in Pi 1.10.0 it needs Google OAuth, not an API key. Patching the request ourselves would mean rewriting requests outside sub-tasks. So policies 1.1.0 to 1.3.0 never switched **into** strong mid-task. That made the free Gemini tier (20 requests/day) a second blocker, and 1.4.0 moved to Kimi K3.1 Pro, which **accepts** another model's tool history (`traces/tuning/decisions-switch-into-kimi.jsonl`, decision 4). 1.4.0 therefore allows cheap → strong mid-task (`provider_constraints.no_mid_task_switch_into_strong: false`). The rule and its code path remain for providers that need it.

## Compaction
Pi compacts when context > window − reserve and replaces old turns with a summary, so the prefix changes. On `session_compact` the plugin resets every model's cache state to cold and logs `cache_reset` (`index.ts`). After a compaction the next call is priced as cold for every model, which makes a switch cheap. The plugin leaves Pi's compaction itself alone.

## Does a model change take effect at the next LLM call? Tested: yes
The plugin calls `pi.setModel` in the `turn_end` handler. In `before_provider_request` it records `ctx.model` for the request actually sent, and after the reply it compares the decided model with both the requested model and the model the provider reported (`set_model_took_effect_at_this_call`). Test: `policy/test-gemini-switch.json` forces a step-up on a failing command (Gemini Flash → Hydrogen); repeated with 1.4.0's models in `policy/test-switch-into-strong.json` (Lightning → Kimi, `traces/tuning/decisions-switch-into-kimi.jsonl`). The next call's request and reply were both Hydrogen (`traces/tuning/decisions-req9-switch-test.jsonl`, decision 1; that same call is the one that returned the 400 above, which is how we found it). The same check is `true` for every call in the Harbor tuning run and the step-down tests.

## Harbor
Harbor 0.28.0, agent adapter `harbor/agents/installed/pi.py`. `harbor_agent/routed_pi.py:RoutedPi` subclasses it: it uploads `extension/` and `policy/`, adds `--extension`, writes traces into the agent logs dir, and passes keys in memory. `PinnedPi` (configs A and B) is the plain adapter plus key passing, without the plugin. The first record of every Best trace is `plugin_loaded`.
