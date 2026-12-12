#!/usr/bin/env bash
# Run one configuration through Harbor on a list of SWE-rebench task ids.
#   scripts/run-config.sh A|B|Best [task-id ...]      (no ids = every id in HELDOUT.md)
# A    = Pi pinned to the strongest model (Gemini 4 Hydrogen), default effort, no plugin
# B    = Pi pinned to the cheapest model (Nemotron 3 Ultra, OpenRouter :free), no plugin
# Best = Pi + copper-route plugin, rules engine, policy/policy.json
# Turn caps (MAX_TURNS) differ by config because B is limited by its free quota; see KNOWN_GAPS.md.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; cd "$ROOT"
CONFIG="${1:?usage: run-config.sh A|B|Best [task-id ...]}"; shift
if [ $# -gt 0 ]; then TASKS=("$@"); else TASKS=($(grep -o 'tasks/swe-rebench/[A-Za-z0-9_.-]*' HELDOUT.md | sed 's#tasks/swe-rebench/##')); fi
case "$CONFIG" in
  A)    AGENT=harbor_agent.routed_pi:PinnedPi; MODEL=google/gemini-4-hydrogen; TURNS="${MAX_TURNS:-25}" ;;
  B)    AGENT=harbor_agent.routed_pi:PinnedPi; MODEL=openrouter/nvidia/nemotron-3-ultra-550b-a55b:free; TURNS="${MAX_TURNS:-7}" ;;
  Best) AGENT=harbor_agent.routed_pi:RoutedPi; MODEL=google/gemini-4-hydrogen; TURNS="${MAX_TURNS:-25}" ;;
  *) echo "unknown config $CONFIG"; exit 2 ;;
esac
OUT="${RUNS_DIR:-runs/heldout}/$CONFIG"; mkdir -p "$OUT"
for t in "${TASKS[@]}"; do
  echo "=== $CONFIG $t (max_turns=$TURNS) $(date -u +%H:%M:%S)"
  PYTHONPATH="$ROOT" harbor run -t "swe-rebench/$t" --agent "$AGENT" -m "$MODEL" \
    --ak version=1.10.0 --ak max_turns="$TURNS" --env-file .env -o "$OUT" --job-name "$t" -y -q || echo "!!! harbor exited non-zero for $t"
done
