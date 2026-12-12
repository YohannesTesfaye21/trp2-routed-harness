# copper-route: a routed harness for Pi

A Pi extension that routes each LLM call, and each sub-task, to a model and a reasoning effort. A separate, versioned policy file ([POLICY.md](POLICY.md), [`policy/policy.json`](policy/policy.json)) makes the decisions. Results on the 5 shared SWE-rebench held-out tasks are in [RESULTS.md](RESULTS.md); the recommendation is in [MEMO.md](MEMO.md).

## Pinned platform

| | Version |
|---|---|
| Pi | `@earendil-works/pi-coding-agent` **1.10.0** (pinned in `package.json`, `docker/Dockerfile.pi`, and every Harbor run via `--ak version=1.10.0`) |
| Harbor | **0.28.0** (`uv tool install harbor==0.28.0`) |
| Harbor agent adapter | Harbor's built-in Pi adapter `harbor/agents/installed/pi.py`, subclassed in [`harbor_agent/routed_pi.py`](harbor_agent/routed_pi.py) (`RoutedPi` = with the plugin, `PinnedPi` = without) |
| Models | strong = `moonshotai/kimi-k3.1-pro`; cheap = `nvidia/nemotron-3.5-lightning-30b-a3b`; both served free by NVIDIA build (build.nvidia.com), Pi provider `nvidia`. Actual spend $0; reference prices (OpenRouter listing, 2026-12-12) in the policy. |

## Install

The plugin is a local Pi package. Install it into the pinned Pi version:

```bash
npm install -g @earendil-works/pi-coding-agent@1.10.0 && pi install ./
```

Keys go in `.env`, which git ignores: `NVIDIA_API_KEY` (used by all held-out runs). `GEMINI_API_KEY` and `OPENROUTER_API_KEY` were used only in tuning and in the aborted attempt 1. Pi extensions run with full machine access, so we ran Pi only inside Docker: `scripts/pi-docker.sh` (image from `docker/Dockerfile.pi`) for local tests, and Harbor's task containers for the benchmark.

## Run a configuration through Harbor on a list of task ids

```bash
scripts/run-config.sh Best              # every id in HELDOUT.md; or: scripts/run-config.sh Best <task-id> <task-id> ...
scripts/run-config.sh A
scripts/run-config.sh B                 # all three configs: max 25 turns
python3 scripts/make_results.py         # rebuilds RESULTS.md from runs/heldout/ and copies Best's decision records to traces/heldout/
```

Output: `runs/heldout/<A|B|Best>/<task-id>/<trial>/` (Harbor's result.json with the test verdict, Pi's session with provider-reported usage, and for Best `agent/router/` with the decision records and the receipt).

## Use it interactively

`/route` explains the recent decisions in plain words. `/route off [cheap|strong]` pins one model (routing off), and `/route on` resumes. Each task writes `decisions-<task>.jsonl` (one record per decision) and `receipt-<task>.json` (model mix, reference cost split, cache hit rate, estimated cost of staying on config A's model) to `ROUTER_TRACE_DIR`.

Tests (offline, no API calls): `npm test`.

## Repository map

| Path | What |
|---|---|
| `extension/` | the plugin: `index.ts` (wiring, traces, `/route`, receipt), `engines.ts` (rules and score engines), `policy.ts` (decisions), `economics.ts` (switch pricing), `subtask.ts` (sub-task level) |
| `policy/policy.json` | the policy (v1.4.0). `test-*.json` are test-only policies used for the evidence in `traces/tuning/` |
| `runs/heldout/`, `traces/heldout/` | held-out runs and Best's decision records |
| `runs/tuning/`, `traces/tuning/` | tuning and test runs (not in RESULTS.md) |
| `runs/heldout-attempt1-aborted/` | attempt 1 (policy 1.3.0, Gemini), stopped by Gemini's 20-requests/day free limit; kept for transparency, not in RESULTS.md |
| DESIGN, POLICY, RESULTS, PREDICTIONS, FAILURES, CLAIMS, KNOWN_GAPS, MEMO | the write-up |

## Credits

- `extension/subtask.ts`: the approach of spawning a fresh `pi --mode json -p --no-session` child process, and the `getPiInvocation` logic (`piInvocation` here), are adapted from Pi's example `examples/extensions/subagent/index.ts` (MIT, earendil-works/pi). Everything else in `subtask.ts` (the spec format, the policy for sub-tasks, usage pricing and the decision record) is ours.
- `docker/Dockerfile.pi` follows Pi's `docs/containerization.md` ("Run Pi in plain Docker").
- `harbor_agent/routed_pi.py` subclasses Harbor's Pi adapter and does not copy it.
- All other code is ours. No Pi source code is copied into this repository; Pi is an npm dependency.
- We looked at `pi-jev-router` (MIT) and chose not to fork it (see DESIGN.md).
