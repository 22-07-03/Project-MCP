// Phase 4, Step 2: the shared tool registry -> AI SDK tools for Genie, bound to one user.
//
// Same names, descriptions and input schemas as /mcp (src/lib/tools/registry.ts).
// What the model sees back is also the same shape as MCP's structuredContent:
//   success  -> the service's JSON
//   refusal  -> { error: { code, message, details? } }   (e.g. ALLERGEN_BLOCKED)
// so the model can read a refusal and explain it, instead of the turn crashing.
//
// `guard` lets Genie add checks on top for a tool (Step 5: the "yes" gate on place_order).
import { tool, type ToolSet } from "ai";
import { z } from "zod";
import { createLogger } from "@/lib/debug";
import type { User } from "@/lib/services/auth";
import { TOOLS, callTool, summarizeResult, type ToolName, type ToolOutcome } from "@/lib/tools/registry";

const log = createLogger("genie:tool");

/** One tool call, as Genie saw it (for the per-turn log, the eval script and tests). */
export type GenieToolCall = {
  name: ToolName;
  args: unknown;
  ok: boolean;
  code?: string;
  summary: Record<string, unknown>;
  ms: number;
};

export type GenieToolOptions = {
  /** Runs before the tool. Return a refusal to block the call, or null to let it run. */
  guard?: (name: ToolName, args: unknown) => Promise<ToolOutcome | null> | ToolOutcome | null;
  /** Called after every tool call (allowed or refused). */
  onCall?: (call: GenieToolCall) => void;
};

/** What the model receives for an outcome (same shape as the MCP structuredContent). */
export function outcomeForModel(outcome: ToolOutcome): unknown {
  if (outcome.ok) return outcome.data;
  const { code, message, details } = outcome;
  return { error: { code, message, ...(details ? { details } : {}) } };
}

export function genieTools(user: User, opts: GenieToolOptions = {}): ToolSet {
  const set: ToolSet = {};
  for (const def of TOOLS) {
    set[def.name] = tool({
      title: def.title,
      description: def.description,
      inputSchema: z.object(def.input),
      execute: async (args: unknown) => {
        const started = Date.now();
        const blocked = opts.guard ? await opts.guard(def.name, args) : null;
        const outcome = blocked ?? (await callTool(def, user, args, log));
        if (blocked && !blocked.ok) log.warn(`${def.name} blocked by Genie guard: ${blocked.code}`, { user_id: user.id });
        opts.onCall?.({
          name: def.name,
          args,
          ok: outcome.ok,
          ...(outcome.ok ? {} : { code: outcome.code }),
          summary: outcome.ok ? summarizeResult(def.name, outcome.data) : { error: outcome.code },
          ms: Date.now() - started,
        });
        return outcomeForModel(outcome);
      },
    });
  }
  return set;
}
