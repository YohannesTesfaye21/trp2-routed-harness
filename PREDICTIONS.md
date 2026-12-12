# Predictions

For each scenario in my interim submission (Sim Hours world `software/yohannestesfaye380-my-world`), the probability (0 to 1) that **my plugin, copper-route (policy 1.3.0, rules engine), causes it in my own runs this week**: the 5 held-out tasks in configuration Best, plus the tuning runs.

Committed **before the first held-out run**. The commit history shows it. Scored against FAILURES.md with a Brier score.

Each interim scenario exists in two versions: the mechanism I drafted, and the catalogue fault Sim Hours admitted (see `trp2-week1/interim/world/MAPPING.md`). A scenario counts as "caused" if **either** version's symptom appears in my traces:

| # | Scenario (symptom) | Drafted mechanism | Admitted (simulated) mechanism | **P(caused this week)** |
|---|---|---|---|---|
| INC-01 | **Flapping step-down**: repeated model switches, each paying a full cold-cache price that the estimate did not predict | The estimator assumes a warm target cache; dwell 0 | The estimator's cache-state snapshot is stale, so it treats the target as warm | **0.05** |
| INC-02 | **Route applied late or below the floor**: the model that served a call is not the model decided for it, or a sensitive-path call runs below its floor | `setModel` called too late (one turn late) | The plugin reads a renamed floor field, so floors are silently ignored | **0.10** |
| INC-03 | **Usage miscounted**: cached tokens counted twice, or billed at the full input price | Cached tokens double-counted across providers | Renamed usage field read as 0, so cached input is billed at the full rate | **0.10** |

## Reasons

### INC-01: 0.05
- **At most one model switch per task is possible.** Policy 1.3.0 starts on strong and may step down once. Stepping back up to strong mid-task is blocked by the provider constraint (Gemini returns 400 after another model's tool calls; see `traces/tuning/decisions-req9-switch-test.jsonl`). A single switch cannot flap.
- **The estimate never assumes a warm target.** `economics.ts` treats the target as warm only if that model answered in this session within its TTL. After a stretch on strong, the cheap target is always priced cold. There is no snapshot job that could go stale: cache state is in memory, updated after every call.
- **Dwell and cap rules exist:** a minimum of 2 turns between switches and at most 8 per task.
- Not 0, because effort changes (low↔high) can repeat on the cheap model, and I have not measured whether an effort change invalidates the provider's cache. If a trace shows repeated effort flips with cache reads dropping to 0 each time, I will count it as a near-INC-01.

### INC-02: 0.10
- **"One turn late" is unlikely.** The decision is made at `turn_end` and `setModel` runs before the next request is built. Every decision record checks `set_model_took_effect_at_this_call`, and it was `true` for every call in every tuning trace (`traces/tuning/`, `runs/tuning/`).
- **The floor-field version is possible but unlikely to show.** `loadPolicy()` checks that both models exist but does **not** check that `minimum_tier_for_paths` is present. A misspelled field would silently remove the floors. I have not misspelled it, and the offline test `floor: an engine's 'cheap' cannot go below the auth/ floor` passes against the real policy file.
- Remaining risk: a held-out repository may have an `auth/` or `payments/` path. If it is first touched after the step-down, the floor requests strong, and Gemini may then return the 400. That would be a floor that cannot be honoured, which I would count here. I gave 0.10 because I do not know the repositories' layouts (I did not read the held-out tasks).

### INC-03: 0.10
- **No double count by construction.** Pi normalises usage so that `input` excludes cached tokens (`pi-ai/dist/api/openai-completions.js`: `input = prompt_tokens − cached − cache_write`). My cost formula (`callCost`) prices `cacheRead` at the cache price and `input + cacheWrite` at the input price, so each token is priced once.
- **Renamed-field risk:** Pi reads cached tokens from three field names (`prompt_tokens_details.cached_tokens`, `prompt_cache_hit_tokens`, `cached_tokens`). The NVIDIA route is new this week. My one direct NVIDIA call reported `prompt_tokens_details.cached_tokens: 0`, so I cannot yet tell "NVIDIA does not cache" apart from "NVIDIA reports the cache elsewhere". If Best's NVIDIA calls show `cacheRead = 0` on long prefixes while the OpenRouter route showed cache hits on the same model, I will count it as INC-03 (cached input billed at the full rate in my reference cost).
- Not higher, because the OpenRouter route of the same model already reported cache reads correctly in tuning (`runs/tuning/.../decisions-*.jsonl`, cacheRead 8,768–13,152).

## How these will be scored
FAILURES.md marks each scenario 1 (happened) or 0 (did not), citing the trace lines. Brier score = mean over the 3 scenarios of (P − outcome)².

---

## Revision for attempt 2 (policy 1.4.0), committed before attempt 2's first held-out run

**Why there is a revision.** Attempt 1 (policy 1.3.0, Gemini 4 Hydrogen as strong) stopped after one Best task: Gemini's free tier allows **20 requests per day per model** (HTTP 429, `GenerateRequestsPerDayPerProjectPerModel-FreeTier`, limit 20), and our tests had used them. The partial runs are kept in `runs/heldout-attempt1-aborted/`. The pool changed to Kimi K3.1 Pro (strong) and Nemotron 3.5 Lightning (cheap), both via NVIDIA build. Kimi accepts another model's tool history, so policy 1.4.0 **allows a mid-task switch back to strong**. That changes the reasoning. The table above (for 1.3.0) is left unchanged; this table is the one for the attempt-2 runs. FAILURES.md scores both.

| # | Scenario | P for 1.3.0 (above) | **P for 1.4.0 (attempt 2)** |
|---|---|---|---|
| INC-01 | Flapping step-down: repeated switches whose cost the estimate under-predicts | 0.05 | **0.30** |
| INC-02 | Route late / below floor | 0.10 | **0.05** |
| INC-03 | Usage miscounted (cached tokens) | 0.10 | **0.15** |

### INC-01: 0.30 (up from 0.05)
- **Round trips are now possible.** Strong → cheap after 5 calm turns, cheap → strong on any signal. With a 2-turn dwell and 25 turns, a task can do about 3 round trips.
- **The estimator may treat Kimi as warm when it is not.** `economics.ts` counts a model as warm if it answered within 300 s. In every Kimi call so far on NVIDIA, the provider reported `cacheRead = 0` (`traces/tuning/decisions-switch-into-kimi.jsonl`, `decisions-step-down-kimi.jsonl`), while Lightning reported cache hits. If Kimi is never cached on this route, every switch **back** to Kimi is priced as partly cached but billed fully uncached. That is the interim INC-01 mechanism (the estimator assumes a warm target).
- Not higher: a round trip needs 5 calm turns on Kimi followed by a new failure on Lightning, and many tasks will end, or stay on one model, before that happens.

### INC-02: 0.05 (down from 0.10)
- The late-route check is unchanged and was `true` in every 1.4.0 test.
- The floor case is easier: a floor hit after a step-down now switches back to strong, and Kimi accepts that, so no 400 is expected.

### INC-03: 0.15 (up from 0.10)
- Kimi's `cacheRead = 0` on every call could mean "NVIDIA does not cache Kimi", or "NVIDIA reports Kimi's cache in a field Pi does not read". In the second case, cached input is billed at the full input rate in my reference cost: the admitted INC-03 mechanism. I cannot tell the two apart from my side. Lightning on the same route does report cache reads, which keeps this from being higher.
