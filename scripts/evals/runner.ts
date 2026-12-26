// Phase 5: one eval conversation with the REAL model. A fresh user per intent (createEvalUser = what
// POST /api/eval/token does), Genie run in-process (runGenieTurn = what /api/chat runs), and a full
// record of every turn: each tool call (name, input, output, ok/refusal code, ms), the reply, tokens,
// latency. Checks (Step 4) and the report (Step 5) only read this record.
//
// Callers must load .env.local and set OPEN_HOURS_TEST_TIME / DEBUG / GUARD_LOG before importing.
import type { UIMessage } from "ai";
import type { Intent } from "./data";

export type EvalToolCall = {
  name: string;
  ok: boolean; // ran and was not refused
  code?: string; // refusal / error code (e.g. ALLERGEN_CONFLICT, NEEDS_USER_YES)
  input: unknown;
  output: unknown;
  ms?: number; // time inside the tool (from the agent's onCall)
};
export type EvalTurn = {
  n: number; // 1-based
  user: string;
  reply: string;
  tools: EvalToolCall[];
  ms: number; // wall time of the whole turn (model + tools)
  steps?: number;
  inputTokens?: number;
  outputTokens?: number;
  finishReason?: string;
  retries: number; // rate-limit waits
  error?: string; // set when the turn failed (network, quota, timeout)
};

export const RETRYABLE = /429|quota|RESOURCE_EXHAUSTED|overloaded|high demand|try again later|503|UNAVAILABLE/i;
/** The free tier's DAILY quota is used up: waiting 40 s won't help, so the run stops (finish later with --resume). */
export const DAILY_LIMIT = /per day|requests per day|RPD|daily limit/i;
export const NETWORK = /fetch failed|ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ConnectTimeout|HeadersTimeout|TimeoutError|aborted/i;

const DEBUG = process.env.EVAL_DEBUG === "1";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const RATE_WAIT_MS = Number(process.env.EVAL_RATE_WAIT_MS ?? 40_000);
const MAX_RETRIES = 3;

/** A useful one-line reason for a failed turn, even when the error's message is empty. */
export function explainError(e: unknown, described = ""): string {
  const inner = (e as { lastError?: unknown })?.lastError ?? e;
  const x = inner as { name?: string; message?: string; statusCode?: number; responseBody?: string; cause?: { message?: string; code?: string } };
  const bits = [
    described,
    x?.statusCode ? `HTTP ${x.statusCode}` : "",
    x?.name && x.name !== "Error" ? x.name : "",
    x?.message ?? "",
    x?.cause?.code ?? x?.cause?.message ?? "",
    x?.responseBody ? `body: ${x.responseBody.replace(/\s+/g, " ").slice(0, 160)}` : "",
  ].filter((b, i, all) => b && all.indexOf(b) === i);
  return (bits.join(" | ") || String(inner) || "unknown error").slice(0, 300);
}

export async function loadRunnerDeps() {
  const { readUIMessageStream } = await import("ai");
  const { runGenieTurn, describeLlmError, TURN_TIMEOUT_MS } = await import("../../src/lib/genie/agent");
  const { createEvalUser } = await import("../../src/lib/services/auth");
  const { clearCart, viewCart } = await import("../../src/lib/services/cart");
  const { cancelOrder, listOrders } = await import("../../src/lib/services/orders");
  const { isToolPart, toolNameOf, refusalOf } = await import("../../src/lib/client/chat-display");
  return { readUIMessageStream, runGenieTurn, describeLlmError, TURN_TIMEOUT_MS, createEvalUser, clearCart, viewCart, cancelOrder, listOrders, isToolPart, toolNameOf, refusalOf };
}
type Deps = Awaited<ReturnType<typeof loadRunnerDeps>>;
type User = import("../../src/lib/services/auth").User;

export class EvalSession {
  messages: UIMessage[] = [];
  turns: EvalTurn[] = [];
  private constructor(private deps: Deps, public intent: Intent, public user: User) {}

  /** Fresh user with the intent's profile (same function as POST /api/eval/token). */
  static async start(deps: Deps, intent: Intent) {
    const { user } = await deps.createEvalUser(intent.profile);
    return new EvalSession(deps, intent, user);
  }

  /** One user message -> one Genie reply. Rate limits wait and retry; other errors are recorded, not thrown. */
  async say(text: string): Promise<EvalTurn> {
    const d = this.deps;
    this.messages.push({ id: `u${this.messages.length}`, role: "user", parts: [{ type: "text", text }] });
    let retries = 0;
    for (;;) {
      const t0 = Date.now();
      let error: string | undefined;
      let msg: UIMessage | undefined;
      let info: { toolCalls: { name: string; ms: number }[]; steps: number; inputTokens?: number; outputTokens?: number; finishReason?: string } | undefined;
      try {
        const result = await d.runGenieTurn({ user: this.user, messages: this.messages, onTurnEnd: (i) => (info = i) });
        let modelError: string | undefined; // the real cause (the UI stream only carries a short text)
        const stream = result.toUIMessageStream({
          onError: (e) => {
            modelError = explainError(e, d.describeLlmError(e).log);
            return modelError;
          },
        });
        for await (const m of d.readUIMessageStream({ stream, onError: (e) => (error = String(e)) })) msg = m;
        if (modelError) error = modelError;
        // The UI stream turns a model error into an "error" chunk + text; the onTurnEnd info is missing then.
        if (!error && !info)
          error =
            Date.now() - t0 >= d.TURN_TIMEOUT_MS - 1000
              ? `timeout: no answer within the ${d.TURN_TIMEOUT_MS / 1000} s turn limit (model or database too slow)`
              : "turn ended without finishing (model / network error)";
      } catch (e) {
        error = String(e);
      }
      if (error && RETRYABLE.test(error) && !DAILY_LIMIT.test(error) && retries < MAX_RETRIES) {
        retries++;
        console.log(`      … rate limited / busy, waiting ${RATE_WAIT_MS / 1000} s (retry ${retries})`);
        await sleep(RATE_WAIT_MS);
        continue;
      }
      const parts = msg?.parts ?? [];
      // Tool calls in order, with their real outputs (from the UI message), plus timing (from onTurnEnd).
      const timings = [...(info?.toolCalls ?? [])];
      const tools: EvalToolCall[] = parts
        .filter((p) => d.isToolPart(p as { type: string }))
        .map((p) => {
          const tp = p as unknown as { type: string; toolCallId: string; state: string; input: unknown; output: unknown; errorText?: string };
          const name = d.toolNameOf(tp);
          const refusal = tp.state === "output-available" ? d.refusalOf(tp.output) : null;
          const ti = timings.findIndex((c) => c.name === name);
          const ms = ti >= 0 ? timings.splice(ti, 1)[0].ms : undefined;
          return {
            name,
            ok: tp.state === "output-available" && !refusal,
            ...(refusal ? { code: refusal.code } : tp.state === "output-error" ? { code: "TOOL_ERROR" } : {}),
            input: tp.input,
            output: tp.state === "output-error" ? { error: tp.errorText } : tp.output,
            ...(ms !== undefined ? { ms } : {}),
          };
        });
      const reply = parts.filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("\n").trim();
      if (msg) this.messages.push({ ...msg, id: `a${this.messages.length}` });
      const turn: EvalTurn = {
        n: this.turns.length + 1,
        user: text,
        reply,
        tools,
        ms: Date.now() - t0,
        steps: info?.steps,
        inputTokens: info?.inputTokens,
        outputTokens: info?.outputTokens,
        finishReason: info?.finishReason,
        retries,
        ...(error ? { error: error.slice(0, 300) } : {}),
      };
      this.turns.push(turn);
      if (DEBUG) {
        for (const c of tools)
          console.log(`      [tool] ${c.name}${c.ok ? "" : ` !${c.code}`} ${c.ms ?? "?"} ms  in=${JSON.stringify(c.input).slice(0, 140)}`);
        console.log(`      [turn] ${turn.ms} ms, steps ${turn.steps ?? "?"}, tokens ${turn.inputTokens ?? "?"} in / ${turn.outputTokens ?? "?"} out, finish ${turn.finishReason ?? "?"}`);
      }
      return turn;
    }
  }

  async cart() {
    return this.deps.viewCart(this.user);
  }
  async orders() {
    return (await this.deps.listOrders(this.user, 50)).orders;
  }
  /** Leave nothing running: cancel this user's open orders, empty the cart. Returns what it did. */
  async cleanup() {
    let cancelled = 0;
    for (const o of await this.orders())
      if (o.can_cancel) {
        await this.deps.cancelOrder(this.user, o.order_id).catch(() => {});
        cancelled++;
      }
    await this.deps.clearCart(this.user).catch(() => {});
    return { cancelled };
  }
}

/** Everything recorded for one intent: the input for the checks (Step 4) and the report (Step 5). */
export type IntentRun = {
  id: number;
  text: string;
  profile: Intent["profile"];
  expect: Record<string, unknown>;
  turns: EvalTurn[];
  rules: string[]; // what the fake user said each time (yes / yes_amount / you_choose / go_ahead)
  stop: string; // why the conversation ended (ordered / asked / no_next_step / max_turns / error)
  final_cart: { restaurant: unknown; items: { dish_id: string; name: string; quantity: number; unit_price?: number }[]; total: number };
  orders: { order_id: string; status: string; total: number; items: unknown }[];
  cleanup: { cancelled: number };
  ms: number;
  error?: string;
};
