// Quick check that the configured LLM works and can call tools.
// Run: npx tsx scripts/check-llm.ts [model]
import { config } from "dotenv";
import { generateText, tool, isStepCount } from "ai";
import { google } from "@ai-sdk/google";
import { z } from "zod";

config({ path: ".env.local" });

const modelId = process.argv[2] ?? process.env.LLM_MODEL ?? "gemini-3.5-flash-lite";

async function main() {
  const started = Date.now();
  const calls: string[] = [];
  const result = await generateText({
    // Newer Gemini models are only served through the Interactions API.
    model: google.interactions(modelId),
    tools: {
      get_dish_price: tool({
        description: "Get the price in rupees of a dish by its id",
        inputSchema: z.object({ dish_id: z.string() }),
        execute: async ({ dish_id }) => {
          calls.push(dish_id);
          return { dish_id, name: "Mysore Masala Dosa", price: 343 };
        },
      }),
    },
    stopWhen: isStepCount(3),
    prompt: "What does dish D0001 cost? Use the tool, then answer in one short sentence.",
  });
  console.log(`model:      ${modelId}`);
  console.log(`tool calls: ${calls.length ? calls.join(", ") : "none"}`);
  console.log(`answer:     ${result.text.trim()}`);
  console.log(`tokens:     ${result.totalUsage.inputTokens} in / ${result.totalUsage.outputTokens} out`);
  console.log(`time:       ${Date.now() - started} ms`);
}

main().catch((e) => {
  console.error(`FAILED (${modelId}):`, e.message ?? e);
  process.exit(1);
});
