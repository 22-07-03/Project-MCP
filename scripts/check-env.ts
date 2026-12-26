// npm run check:env  ->  which settings are set, WITHOUT printing any value.
// Reads .env.local like the app does. Exit code 1 if a required one is missing.
import { config } from "dotenv";

config({ path: ".env.local", quiet: true });

type Row = { name: string; need: "required" | "optional"; why: string };
const provider = (process.env.LLM_PROVIDER ?? "google").toLowerCase();
const rows: Row[] = [
  { name: "DATABASE_URL", need: "required", why: "Neon Postgres connection string" },
  { name: "LLM_PROVIDER", need: "optional", why: "google (default) or groq" },
  { name: "LLM_MODEL", need: "optional", why: "default gemini-3.5-flash-lite" },
  {
    name: "GOOGLE_GENERATIVE_AI_API_KEY",
    need: provider === "google" ? "required" : "optional",
    why: "Gemini key (Genie chat + evals)",
  },
  { name: "GROQ_API_KEY", need: provider === "groq" ? "required" : "optional", why: "backup LLM" },
  { name: "OPEN_HOURS_TEST_TIME", need: "optional", why: "pinned IST clock, e.g. 13:00 on the public demo" },
  { name: "ENFORCE_OPEN_HOURS", need: "optional", why: "false = ignore opening hours" },
];

let missing = 0;
console.log(`LLM provider: ${provider}\n`);
for (const r of rows) {
  const v = process.env[r.name];
  const set = v !== undefined && v.trim() !== "";
  if (!set && r.need === "required") missing++;
  const shown = !set ? "-" : r.name.endsWith("_KEY") || r.name === "DATABASE_URL" ? `set (${v!.length} chars)` : v;
  console.log(`${set ? "OK  " : r.need === "required" ? "MISSING" : "--  "}  ${r.name.padEnd(30)} ${String(shown).padEnd(22)} ${r.need}: ${r.why}`);
}
console.log(missing ? `\n${missing} required setting(s) missing.` : "\nAll required settings are set.");
process.exit(missing ? 1 : 0);
