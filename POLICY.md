# Routing policy, version 1.4.0

The policy file is [`policy/policy.json`](policy/policy.json). **The policy decides; the engines only suggest.** An engine proposes a model; the policy below can overrule it, and nothing an engine (or the task text) says can push a call below a floor. To change routing, edit the policy file, not the code. The version number changes with every edit.

## Allowed models

| Name in the policy | Model | Reached through | Reference price per 1M tokens (input / output / cached input) | Normal effort | Raised effort |
|---|---|---|---|---|---|
| **strong** | Kimi K3.1 Pro (Moonshot AI) | NVIDIA build (free) | $0.253 / $8.10 / $0.18 | medium | high |
| **cheap** | Nemotron 3.5 Lightning (NVIDIA) | NVIDIA build (free) | $0.05 / $0.16 / $0.01 | low | high |

Prices were checked on 2026-12-12 (OpenRouter's model listing). We pay $0; the prices are used to compare options and to report what the same tokens would cost. Strong costs 5.06× cheap per input token and 50.6× per output token. Note that for strong, cached input costs 71% of normal input, so its cache saves little.

History: versions 1.1.0 to 1.3.0 used Gemini 4 Hydrogen as strong and Nemotron 3 Ultra as cheap. Gemini's free tier allows only 20 requests a day, which made the benchmark impossible, so 1.4.0 changed the models.

## Limits

- **Cost ceiling per task: $0.50** (reference cost). Once a task's reference spend reaches $0.50, it moves to cheap and gets no more raised effort.
- **Latency target: 60 seconds per call.** This is a target that we report against, not a rule that changes routing (see KNOWN_GAPS.md).

## Minimum model for sensitive paths (floors)

| If the agent touches a file path containing… | the call must use at least… |
|---|---|
| `payments/` | strong |
| `auth/` | strong |

"Touches" means an actual read, edit or write tool call on such a path, or a shell command naming it. **Words in the task description never lower a floor.** Once such a path has been touched, the task never steps down for the rest of the run.

## When to step up (any one signal)

1. A shell command failed (non-zero exit code).
2. Tests are failing (test output shows failures or errors).
3. The same file has been edited **3 times**.
4. **4 turns** in a row without progress (no successful edit and no passing test).

Stepping up means: **on cheap, switch to strong**; on strong, raise the effort to high. If a switch is not allowed yet (see "When not to switch"), cheap raises its effort to high instead. For a hard sub-problem, the agent can also hand a written, self-contained sub-task to a fresh agent.

(Versions 1.1.0 to 1.3.0 never switched back to strong mid-task: Gemini rejected a conversation whose earlier tool calls came from another model. Kimi accepts it, so the rule `provider_constraints.no_mid_task_switch_into_strong` is off in 1.4.0.)

## When to step down

- Every task **starts on strong**.
- After **5 calm turns in a row** (no signal), step down from strong to cheap, **but only if** the extra cost of the switch on the next call is smaller than what cheap saves over the next 3 turns. The switch is priced before it happens (see DESIGN.md).
- Raised effort drops back to normal after 5 calm turns.

## When not to switch

- At least **2 turns** between two model switches.
- At most **8 switches** per task.

## Turning routing off

Type `/route off` in Pi to pin the current model (or `/route off cheap` / `/route off strong`). `/route on` resumes routing. `/route` on its own explains the last decisions in plain words. In a scripted run, set `ROUTER_OFF=cheap` or `ROUTER_OFF=strong`.

## The rules in order

For every call, the first rule that applies wins: (1) routing off → pinned model; (2) floors; (3) cost ceiling; (4) step up (switch cheap → strong, or raise effort); (5) stay, or drop raised effort after 5 calm turns; (6) the no-switch rules; (7) step down only if it pays for itself. The rule that fired is written into every decision record.
