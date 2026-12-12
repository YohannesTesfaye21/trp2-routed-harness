#!/usr/bin/env bash
# Run Pi 1.10.0 inside Docker. Only ./sandbox (as /workspace) and ./extension (read-only) are visible to Pi.
# Keys come from ./.env and never enter the image or the repo.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# No -i: the prompt is passed as an argument. With stdin attached, Pi waits for piped input forever.
docker run --rm \
  --env-file "$ROOT/.env" \
  -v "$ROOT/sandbox:/workspace" \
  -v "$ROOT/extension:/extension:ro" \
  -v "$ROOT/policy:/policy:ro" \
  -v "$ROOT/traces:/traces" \
  $(env | grep -o "^ROUTER_[A-Z_]*" | sed "s/^/-e /" | tr "\n" " ") \
  pi-routed:1.10.0 pi "$@"
