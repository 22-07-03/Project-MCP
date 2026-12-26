// Phase 4, Step 1: spike. Prove that streaming + tool calls work on OUR stack
// (ai v7, @ai-sdk/google Interactions API, Next 16) before building the UI.
//
//   npx tsx scripts/spike-genie.ts          # mock model only (no Gemini call)
//   npx tsx scripts/spike-genie.ts live     # + one real Gemini turn
//
// Checks:
//   A. ai/test mock model -> streamText runs a REAL tool (view_cart) and streams
//      the tool call, the tool result and the final text.
//   B. toUIMessageStreamResponse() gives the SSE format the useChat hook reads
//      (we print the chunk types it sends).
//   C. live: Gemini + 2 real tools (search_restaurants, view_cart); timings:
//      time to first chunk, each step, total; tokens in/out.
import { config } from "dotenv";
config({ path: ".env.local", quiet: true });
process.env.DEBUG ??= "false";
process.env.OPEN_HOURS_TEST_TIME ??= "13:00";

const t0 = Date.now();
const ms = () => `${String(Date.now() - t0).padStart(6)} ms`;
const log = (...a: unknown[]) => console.log(`[genie:spike] ${ms()}`, ...a);
let failed = 0;
function check(name: string, ok: boolean, extra = "") {
  if (!ok) failed++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  (${extra})` : ""}`);
}

/** Read an SSE Response body and return the parsed `data:` JSON chunks. */
async function readSse(res: Response): Promise<Record<string, unknown>[]> {
  const text = await res.text();
  return text
    .split("\n")
    .filter((l) => l.startsWith("data: ") && l !== "data: [DONE]")
    .map((l) => JSON.parse(l.slice(6)));
}

async function main() {
  const { streamText, tool, isStepCount } = await import("ai");
  const { MockLanguageModelV4, convertArrayToReadableStream } = await import("ai/test");
  const { z } = await import("zod");
  const { createEvalUser } = await import("../src/lib/services/auth");
  const { viewCart } = await import("../src/lib/services/cart");
  const { searchRestaurants, searchSchema } = await import("../src/lib/services/catalog");

  const { user } = await createEvalUser({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 300 });
  log("eval user", user.id.slice(0, 8), "Bengaluru veg, no peanut, budget 300");

  // The 2 tools, wired to the REAL services for this user.
  const toolCalls: string[] = [];
  const tools = {
    search_restaurants: tool({
      description: "Find restaurants in the user's city and the dishes they can eat.",
      inputSchema: searchSchema,
      execute: async (args) => {
        toolCalls.push("search_restaurants");
        const r = (await searchRestaurants(user, args)) as { result_count?: number; restaurants?: unknown[] };
        // keep the result small for the model in the spike
        return { result_count: r.result_count, restaurants: (r.restaurants ?? []).slice(0, 3) };
      },
    }),
    view_cart: tool({
      description: "Current cart: restaurant, items, total.",
      inputSchema: z.object({}),
      execute: async () => {
        toolCalls.push("view_cart");
        return viewCart(user);
      },
    }),
  };

  // ---------------------------------------------------------------- A + B: mock
  console.log("\n=== A/B - mock model (no network) ===");
  const usage = {
    inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 5, text: 5, reasoning: undefined },
  };
  const mock = new MockLanguageModelV4({
    doStream: [
      // step 1: the model calls view_cart
      {
        stream: convertArrayToReadableStream([
          { type: "tool-call", toolCallId: "call-1", toolName: "view_cart", input: "{}" },
          { type: "finish", usage, finishReason: { unified: "tool-calls", raw: undefined } },
        ]),
      },
      // step 2: the model answers in text
      {
        stream: convertArrayToReadableStream([
          { type: "text-start", id: "t1" },
          { type: "text-delta", id: "t1", delta: "Your cart " },
          { type: "text-delta", id: "t1", delta: "is empty." },
          { type: "text-end", id: "t1" },
          { type: "finish", usage, finishReason: { unified: "stop", raw: undefined } },
        ]),
      },
    ],
  });

  const mockResult = streamText({
    model: mock,
    system: "You are Genie.",
    messages: [{ role: "user", content: "what's in my cart?" }],
    tools,
    stopWhen: isStepCount(8),
  });
  const chunks = await readSse(mockResult.toUIMessageStreamResponse());
  const types = chunks.map((c) => c.type as string);
  log("UI chunk types:", [...new Set(types)].join(", "));
  const out = chunks.find((c) => c.type === "tool-output-available") as { output?: { item_count?: number } } | undefined;
  check("mock: view_cart really ran", toolCalls.includes("view_cart"));
  check("mock: tool call streamed (tool-input-available)", types.includes("tool-input-available"));
  check("mock: tool result streamed (tool-output-available)", !!out, `item_count=${out?.output?.item_count}`);
  check("mock: text streamed (text-delta)", types.includes("text-delta"));
  check("mock: 2 model steps (start-step x2)", types.filter((t) => t === "start-step").length === 2);
  check("mock: ends with finish", types.at(-1) === "finish");

  // ---------------------------------------------------------------- C: live
  if (process.argv[2] !== "live") {
    console.log("\n(live Gemini check skipped: run with `live`)");
  } else {
    console.log("\n=== C - live Gemini ===");
    const { google } = await import("@ai-sdk/google");
    const modelId = process.env.LLM_MODEL ?? "gemini-3.5-flash-lite";
    log("model", modelId);
    toolCalls.length = 0;
    const start = Date.now();
    let firstChunk = 0;
    const stepTimes: number[] = [];
    let stepStart = Date.now();

    const live = streamText({
      model: google.interactions(modelId),
      system:
        "You are Genie, Twiggy's food ordering assistant. Use the tools. " +
        "The user is vegetarian, allergic to peanut, in Bengaluru, budget Rs 300. Answer in 2 short sentences.",
      messages: [{ role: "user", content: "Suggest something spicy under 300, and tell me what's in my cart." }],
      tools,
      stopWhen: isStepCount(8),
      onChunk: () => {
        if (!firstChunk) firstChunk = Date.now() - start;
      },
      onStepFinish: (step) => {
        const took = Date.now() - stepStart;
        stepTimes.push(took);
        stepStart = Date.now();
        log(`step ${stepTimes.length}: ${took} ms, tools: ${step.toolCalls.map((c) => c.toolName).join(", ") || "-"}, finish: ${step.finishReason}`);
      },
    });

    const liveChunks = await readSse(live.toUIMessageStreamResponse());
    const liveTypes = liveChunks.map((c) => c.type as string);
    const text = liveChunks
      .filter((c) => c.type === "text-delta")
      .map((c) => c.delta)
      .join("");
    const u = await live.totalUsage;
    const total = Date.now() - start;
    log("tools called:", toolCalls.join(", ") || "none");
    log("answer:", text.trim().replace(/\s+/g, " "));
    log(`first chunk ${firstChunk} ms | steps ${stepTimes.join(" / ")} ms | total ${total} ms`);
    log(`tokens ${u.inputTokens} in / ${u.outputTokens} out`);
    check("live: Gemini called at least one real tool", toolCalls.length > 0, toolCalls.join(","));
    check("live: tool calls + results streamed", liveTypes.includes("tool-input-available") && liveTypes.includes("tool-output-available"));
    check("live: final text streamed", text.trim().length > 0);
    check("live: no error chunk", !liveTypes.includes("error"), JSON.stringify(liveChunks.find((c) => c.type === "error") ?? ""));
  }

  console.log(`\n${failed === 0 ? "ALL PASS" : `${failed} FAILED`}`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error("SPIKE CRASHED:", e);
  process.exit(1);
});
