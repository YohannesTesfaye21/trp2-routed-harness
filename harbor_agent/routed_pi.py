"""Harbor agent: Harbor's built-in Pi adapter plus the copper-route extension.

Use with:  harbor run --agent harbor_agent.routed_pi:RoutedPi ...
It (1) uploads extension/ and policy/ into the task container, (2) adds `--extension` to Pi's command line,
(3) points the router's traces at the agent logs dir (Harbor copies it back into the job folder), and
(4) passes both provider keys to Pi in memory only (never written into Harbor's job config files).
Everything else (installing Pi at the pinned version, max_turns, session logs, ATIF trajectory) is Harbor's Pi adapter.
"""

import os
from pathlib import Path

from harbor.agents.installed.pi import Pi

REPO = Path(__file__).resolve().parent.parent
REMOTE = "/tmp/copper-route"
KEYS = ("GEMINI_API_KEY", "OPENROUTER_API_KEY", "NVIDIA_API_KEY")


class RoutedPi(Pi):
    @staticmethod
    def name() -> str:
        return "pi-copper-route"

    def _router_env(self) -> dict[str, str]:
        env = {k: os.environ[k] for k in KEYS if os.environ.get(k)}
        env["ROUTER_TRACE_DIR"] = str(self.environment_logs_dir / "router")
        env["ROUTER_TASK_ID"] = Path(self.logs_dir).parent.name  # Harbor's trial name, e.g. copier-org__copier-2646__AbC12
        if os.environ.get("ROUTER_ENGINE"):
            env["ROUTER_ENGINE"] = os.environ["ROUTER_ENGINE"]
        return env

    async def exec_as_agent(self, environment, command, env=None, cwd=None, timeout_sec=None):
        return await super().exec_as_agent(environment, command, env={**self._router_env(), **(env or {})}, cwd=cwd, timeout_sec=timeout_sec)

    def build_cli_flags(self) -> str:
        flags = super().build_cli_flags()
        return f"{flags} --extension {REMOTE}/extension/index.ts".strip()

    async def run(self, instruction, environment, context):
        await environment.upload_dir(REPO / "extension", f"{REMOTE}/extension")
        await environment.upload_dir(REPO / "policy", f"{REMOTE}/policy")
        await super().run(instruction, environment, context)


class PinnedPi(Pi):
    """Configs A and B: Harbor's plain Pi adapter, NO plugin. Only passes the provider keys in memory
    (same key handling as RoutedPi, so no key is written into Harbor's job config files)."""

    @staticmethod
    def name() -> str:
        return "pi-pinned"

    async def exec_as_agent(self, environment, command, env=None, cwd=None, timeout_sec=None):
        keys = {k: os.environ[k] for k in KEYS if os.environ.get(k)}
        return await super().exec_as_agent(environment, command, env={**keys, **(env or {})}, cwd=cwd, timeout_sec=timeout_sec)
