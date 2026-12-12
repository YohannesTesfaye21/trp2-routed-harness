// Level 2 routing: a sub-task runs in a FRESH Pi process with a written spec, on a model the policy picks.
// The child sees only the spec (goal, files, acceptance check), never the parent's conversation.
// A fresh context has no warm cache on any model, so the switch premium is ~0: this is the cheap moment to switch.
// Process-spawning approach adapted from Pi's examples/extensions/subagent (MIT); see README credits.

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { Type } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Tier } from "./engines.ts";
import { callCost, round6 } from "./economics.ts";
import type { Policy } from "./policy.ts";

interface Deps {
  policy: Policy;
  write: (rec: object) => void;
  getTouched: () => string[];
  getSpent: () => number;
  addSpent: (usd: number) => void;
}

let subtaskCount = 0;

function piInvocation(args: string[]): { command: string; args: string[] } {
  const script = process.argv[1];
  if (script && fs.existsSync(script)) return { command: process.execPath, args: [script, ...args] };
  return { command: "pi", args };
}

export function registerSubtaskTool(pi: ExtensionAPI, deps: Deps) {
  pi.registerTool({
    name: "routed_subtask",
    label: "Routed sub-task",
    description:
      "Delegate a self-contained sub-task (e.g. 'find where X is defined and summarise', 'write a failing test for Y') to a fresh agent " +
      "with no access to this conversation. Give a complete written spec. The router picks the model. Returns the sub-agent's final answer.",
    parameters: Type.Object({
      goal: Type.String({ description: "What the sub-agent must do, fully self-contained" }),
      files: Type.Array(Type.String(), { description: "Paths the sub-agent should look at" }),
      acceptance: Type.String({ description: "How the sub-agent knows it is done (a command to run or a question to answer)" }),
      difficulty: Type.Optional(Type.String({ description: "'routine' or 'hard' (a hint; the policy may override it)" })),
    }),
    async execute(_id: string, params: any, signal: AbortSignal) {
      const { policy } = deps;
      subtaskCount += 1;
      // Policy for sub-tasks: engine hint -> floors -> ceiling. Same rules and order as the session level.
      let tier: Tier = params.difficulty === "hard" ? "strong" : "cheap";
      let rule = params.difficulty === "hard" ? "subtask_hint_hard" : "subtask_default_cheap";
      for (const f of policy.minimum_tier_for_paths) {
        if ((params.files ?? []).some((p: string) => p.includes(f.path_contains)) && tier !== f.minimum) { tier = f.minimum; rule = `floor:${f.path_contains}`; }
      }
      if (deps.getSpent() >= policy.cost_ceiling_usd_per_task && tier === "strong" && !rule.startsWith("floor")) { tier = "cheap"; rule = "cost_ceiling"; }
      const m = policy.models[tier];

      // The spec is the ONLY context the child gets.
      const spec = [
        `You are a sub-agent with a fresh context. Do only this sub-task.`,
        `GOAL: ${params.goal}`,
        `FILES: ${(params.files ?? []).join(", ") || "(none given)"}`,
        `DONE WHEN: ${params.acceptance}`,
        `Reply with a short final answer for the parent agent.`,
      ].join("\n");

      const args = ["--mode", "json", "-p", "--no-session", "--provider", m.provider, "--model", m.id, "--thinking", m.effort, spec];
      const inv = piInvocation(args);
      const started = Date.now();
      const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0 };
      let finalText = "";
      let stderr = "";
      const code: number = await new Promise((resolve) => {
        const child = spawn(inv.command, inv.args, { cwd: process.cwd(), env: { ...process.env, ROUTER_SUBTASK: "1" }, stdio: ["ignore", "pipe", "pipe"] });
        signal?.addEventListener("abort", () => child.kill("SIGTERM"));
        let buf = "";
        child.stdout.on("data", (d) => {
          buf += d.toString();
          let i;
          while ((i = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, i); buf = buf.slice(i + 1);
            try {
              const ev = JSON.parse(line);
              if (ev.type === "message_end" && ev.message?.role === "assistant") {
                const u = ev.message.usage ?? {};
                usage.input += u.input ?? 0; usage.output += u.output ?? 0; usage.cacheRead += u.cacheRead ?? 0; usage.cacheWrite += u.cacheWrite ?? 0; usage.calls++;
                const t = (ev.message.content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("");
                if (t) finalText = t;
              }
            } catch { /* non-JSON line */ }
          }
        });
        child.stderr.on("data", (d) => { stderr += d.toString(); });
        child.on("close", (c) => resolve(c ?? 1));
      });
      const usd = callCost(m, usage.cacheRead, usage.input + usage.cacheWrite, usage.output);
      deps.addSpent(usd);
      deps.write({
        kind: "decision", level: "subtask", subtask_index: subtaskCount, rule_fired: rule,
        engine_input: { difficulty_hint: params.difficulty ?? null, files: params.files }, engine_output: { tier },
        decided_model: `${m.provider}/${m.id}`, effort: m.effort,
        estimate: { note: "fresh context: no model has a warm cache for this spec, so the switch premium is 0", premiumUsd: 0 },
        spec_chars: spec.length,
        actual: { usage, reference_cost_usd: round6(usd), wall_ms: Date.now() - started, exit_code: code, error: code ? stderr.slice(-500) : null },
      });
      return {
        content: [{ type: "text", text: code === 0 ? finalText || "(sub-agent returned no text)" : `sub-agent failed (exit ${code}): ${stderr.slice(-500)}` }],
        details: { tier, model: `${m.provider}/${m.id}`, usage, reference_cost_usd: round6(usd) },
      };
    },
  } as any);
}
