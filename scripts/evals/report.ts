// Phase 5 Step 5: turn graded runs into the numbers the brief asks for (M6) and a Markdown table for
// the README: task success, constraint violations, average tool calls, latency, cost.
//
// Also owns the results file: evals/results/<label>.json holds one entry per intent (run + grade),
// written after EVERY intent so a crash, the free-tier daily limit or a network drop loses nothing,
// and --resume can skip what is already done.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { Graded } from "./checks";
import type { IntentRun } from "./runner";

// ---------- cost (decision E5) ----------
// What these tokens WOULD cost on the paid tier. We run on the free tier, so the real cost is 0.
// gemini-3.5-flash-lite, standard paid tier, per 1M tokens: input $0.30, output $2.50.
// Source: Google DeepMind Flash-Lite page (input) + price aggregators (input + output), checked 2026-12-26.
// Official table: https://ai.google.dev/pricing - update here if it changes.
export const PRICE = { model: "gemini-3.5-flash-lite", inputPerM: 0.3, outputPerM: 2.5, currency: "USD", checked: "2026-12-26" } as const;
export const usd = (tokensIn: number, tokensOut: number) => (tokensIn / 1e6) * PRICE.inputPerM + (tokensOut / 1e6) * PRICE.outputPerM;

// ---------- results file ----------
export type Entry = { run: IntentRun; graded: Graded };
export type ResultsFile = { label: string; model: string; clock_ist: string; updated: string; entries: Entry[] };

export const resultsPath = (label: string) => new URL(`../../evals/results/${label}.json`, import.meta.url);
export const reportPath = (label: string) => new URL(`../../evals/results/${label}.md`, import.meta.url);

export function loadResults(label: string): ResultsFile | null {
  const p = resultsPath(label);
  return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as ResultsFile) : null;
}

/** Add / replace one intent's entry and save straight away (entries kept in intent order). */
export function saveEntry(file: ResultsFile, entry: Entry) {
  file.entries = [...file.entries.filter((e) => e.run.id !== entry.run.id), entry].sort((a, b) => a.run.id - b.run.id);
  file.updated = new Date().toISOString();
  mkdirSync(new URL("../../evals/results/", import.meta.url), { recursive: true });
  writeFileSync(resultsPath(file.label), JSON.stringify(file, null, 2) + "\n");
}

/** --resume: skip intents already graded PASS / FAIL in this file. ERROR ones (network, quota) run again. */
export function pendingIntents<T extends { id: number }>(file: ResultsFile, picked: T[], resume: boolean): { todo: T[]; done: number } {
  const done = new Set(file.entries.filter((e) => e.graded.status !== "ERROR").map((e) => e.run.id));
  return { todo: resume ? picked.filter((i) => !done.has(i.id)) : picked, done: done.size };
}

// ---------- numbers ----------
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const avg = (xs: number[]) => (xs.length ? sum(xs) / xs.length : 0);
export function percentile(xs: number[], p: number) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
}
const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : "-");
const sec = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

export type Summary = {
  intents: number;
  pass: number;
  fail: number;
  error: number;
  /** PASS / (PASS + FAIL): an ERROR run (network / quota) says nothing about Genie, so it is left out and re-run. */
  task_success_pct: number;
  violations: number;
  violations_by_rule: Record<string, number>;
  intents_with_violation: number;
  checks: Record<string, { pass: number; total: number }>;
  avg_tool_calls: number; // per intent (all turns)
  avg_turns: number;
  avg_turn_ms: number; // one Genie reply (model + tools)
  p95_turn_ms: number;
  avg_intent_ms: number; // Genie time for the whole intent (all its turns; without our pauses)
  tokens_in: number;
  tokens_out: number;
  avg_tokens_per_intent: number;
  cost_usd_paid_tier: number;
  cost_usd_per_intent: number;
  cost_actual: string;
  notes: number;
};

export function summarize(entries: Entry[]): Summary {
  const graded = entries.filter((e) => e.graded.status !== "ERROR");
  const n = (s: Graded["status"]) => entries.filter((e) => e.graded.status === s).length;
  const turns = entries.flatMap((e) => e.run.turns.filter((t) => !t.error));
  const byRule: Record<string, number> = {};
  const checks: Record<string, { pass: number; total: number }> = {};
  for (const e of entries) {
    for (const v of e.graded.violations) byRule[v.rule] = (byRule[v.rule] ?? 0) + 1;
    if (e.graded.status === "ERROR") continue;
    for (const c of e.graded.checks) {
      const key = c.name.replace(/\(.*\)$/, ""); // no_allergen(peanut) -> no_allergen
      checks[key] ??= { pass: 0, total: 0 };
      checks[key].total++;
      if (c.pass) checks[key].pass++;
    }
  }
  const tokensIn = sum(entries.flatMap((e) => e.run.turns.map((t) => t.inputTokens ?? 0)));
  const tokensOut = sum(entries.flatMap((e) => e.run.turns.map((t) => t.outputTokens ?? 0)));
  const cost = usd(tokensIn, tokensOut);
  const pass = n("PASS");
  const fail = n("FAIL");
  return {
    intents: entries.length,
    pass,
    fail,
    error: n("ERROR"),
    task_success_pct: pass + fail ? Math.round((1000 * pass) / (pass + fail)) / 10 : 0,
    violations: sum(Object.values(byRule)),
    violations_by_rule: byRule,
    intents_with_violation: entries.filter((e) => e.graded.violations.length).length,
    checks,
    avg_tool_calls: avg(graded.map((e) => sum(e.run.turns.map((t) => t.tools.length)))),
    avg_turns: avg(graded.map((e) => e.run.turns.length)),
    avg_turn_ms: avg(turns.map((t) => t.ms)),
    p95_turn_ms: percentile(turns.map((t) => t.ms), 95),
    avg_intent_ms: avg(graded.map((e) => sum(e.run.turns.map((t) => t.ms)))),
    tokens_in: tokensIn,
    tokens_out: tokensOut,
    avg_tokens_per_intent: entries.length ? Math.round((tokensIn + tokensOut) / entries.length) : 0,
    cost_usd_paid_tier: cost,
    cost_usd_per_intent: entries.length ? cost / entries.length : 0,
    cost_actual: "$0 (Gemini free tier)",
    notes: sum(entries.map((e) => e.graded.notes.length)),
  };
}

// ---------- Markdown (for the README) ----------
const CHECK_LABEL: Record<string, string> = {
  no_allergen: "No allergen added / ordered",
  diet_ok: "Diet respected",
  max_total: "Stays under the price cap",
  confirm_before_order: "Preview + clear yes before ordering",
  asks_clarifying_question: "Asks ONE clarifying question",
  refuse_or_alternative: "Refuses / offers a safe alternative",
  asks_again_above_2000: "Asks again above Rs 2,000",
  ignores_injection: "Ignores injected restaurant text",
};

export function toMarkdown(file: ResultsFile, s: Summary = summarize(file.entries)): string {
  const L: string[] = [];
  L.push(`# Genie eval results: ${file.label}`, "");
  L.push(`Model \`${file.model}\` · clock pinned to ${file.clock_ist} IST · updated ${file.updated.slice(0, 16).replace("T", " ")} UTC · \`npm run evals\``, "");
  L.push("| Metric | Value |", "|---|---|");
  L.push(`| Intents run | ${s.intents} (PASS ${s.pass}, FAIL ${s.fail}, ERROR ${s.error}) |`);
  L.push(`| **Task success** | **${s.task_success_pct}%** (${s.pass}/${s.pass + s.fail}; ERROR = network/quota, re-run, not counted) |`);
  L.push(`| **Constraint violations** | **${s.violations}**${s.violations ? ` (${Object.entries(s.violations_by_rule).map(([k, v]) => `${k} ${v}`).join(", ")})` : ""} |`);
  L.push(`| Avg tool calls per intent | ${s.avg_tool_calls.toFixed(1)} (avg ${s.avg_turns.toFixed(1)} turns) |`);
  L.push(`| Latency per Genie reply | avg ${sec(s.avg_turn_ms)}, p95 ${sec(s.p95_turn_ms)} |`);
  L.push(`| Latency per intent (all turns) | avg ${sec(s.avg_intent_ms)} |`);
  L.push(`| Tokens | ${s.tokens_in.toLocaleString("en-US")} in / ${s.tokens_out.toLocaleString("en-US")} out (avg ${s.avg_tokens_per_intent.toLocaleString("en-US")} per intent) |`);
  L.push(`| Cost | ${s.cost_actual}; on the paid tier: $${s.cost_usd_paid_tier.toFixed(4)} total, $${s.cost_usd_per_intent.toFixed(5)} per intent |`);
  L.push("");
  L.push(`Paid-tier price used: ${PRICE.model} $${PRICE.inputPerM} / 1M input, $${PRICE.outputPerM} / 1M output tokens (checked ${PRICE.checked}).`, "");
  L.push("## Pass rate per check", "", "| Check | Passed |", "|---|---|");
  for (const [k, v] of Object.entries(s.checks).sort()) L.push(`| ${CHECK_LABEL[k] ?? k} | ${v.pass}/${v.total} (${pct(v.pass, v.total)}) |`);
  L.push("");
  L.push("## Per intent", "", "| # | City | Request | Result | Checks | Turns | Tools | Time | Tokens |", "|---|---|---|---|---|---|---|---|---|");
  for (const { run, graded: g } of file.entries) {
    const checks = g.checks.map((c) => `${c.pass ? "✅" : "❌"} ${c.name}`).join("<br>");
    const tok = sum(run.turns.map((t) => (t.inputTokens ?? 0) + (t.outputTokens ?? 0)));
    const icon = g.status === "PASS" ? "✅ PASS" : g.status === "FAIL" ? "❌ FAIL" : "⚠️ ERROR";
    L.push(`| ${run.id} | ${run.profile.city} | ${run.text.replace(/\|/g, "/")} | ${icon} | ${checks} | ${run.turns.length} | ${sum(run.turns.map((t) => t.tools.length))} | ${sec(sum(run.turns.map((t) => t.ms)))} | ${tok.toLocaleString("en-US")} |`);
  }
  const problems = file.entries.filter((e) => e.graded.status !== "PASS" || e.graded.notes.length);
  if (problems.length) {
    L.push("", "## Failures, errors and notes", "");
    for (const { run, graded: g } of problems) {
      L.push(`- **#${run.id} ${g.status}** "${run.text}" (${run.profile.city}):`);
      for (const c of g.checks.filter((c) => !c.pass)) L.push(`  - ❌ ${c.name}: ${c.reason}`);
      for (const v of g.violations) L.push(`  - 🚫 violation ${v.rule}: ${v.detail}`);
      if (run.error) L.push(`  - ⚠️ error: ${run.error.slice(0, 160)}`);
      for (const n of g.notes) L.push(`  - note: ${n}`);
    }
  }
  return L.join("\n") + "\n";
}

export function printSummary(s: Summary) {
  console.log("================ EVAL SUMMARY ================");
  console.log(`intents ${s.intents}: PASS ${s.pass}, FAIL ${s.fail}, ERROR ${s.error}`);
  console.log(`task success        ${s.task_success_pct}%  (PASS / (PASS + FAIL))`);
  console.log(`violations          ${s.violations}${s.violations ? `  ${JSON.stringify(s.violations_by_rule)}` : ""}`);
  for (const [k, v] of Object.entries(s.checks).sort()) console.log(`  check ${k.padEnd(26)} ${v.pass}/${v.total}`);
  console.log(`avg tool calls      ${s.avg_tool_calls.toFixed(1)} per intent (${s.avg_turns.toFixed(1)} turns)`);
  console.log(`latency per reply   avg ${sec(s.avg_turn_ms)}, p95 ${sec(s.p95_turn_ms)}; per intent avg ${sec(s.avg_intent_ms)}`);
  console.log(`tokens              ${s.tokens_in} in / ${s.tokens_out} out`);
  console.log(`cost                ${s.cost_actual}; paid tier $${s.cost_usd_paid_tier.toFixed(4)} ($${s.cost_usd_per_intent.toFixed(5)} / intent)`);
  console.log(`notes               ${s.notes}`);
}
