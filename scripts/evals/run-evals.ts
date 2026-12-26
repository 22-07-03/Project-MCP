// Phase 5 evals: run the sample intents (data/intents.json) through Genie with the REAL model.
//
//   npm run evals                      all 40
//   npm run evals -- --only 4,8        some of them
//   npm run evals -- --from 20         20..40
//   npm run evals -- --resume          skip intents already PASS/FAIL in today's file (re-runs ERRORs)
//   npm run evals -- --label before    write evals/results/before.json + .md (default label: today's date)
//   EVAL_DEBUG=1 npm run evals -- --only 8    + every tool call, tokens, timing
//
// Each intent: fresh user -> Genie turn -> the FAKE USER (fake-user.ts) answers by fixed rules -> ...
// until an order is placed or there is nothing left to say (max 5 turns). Then cleanup (cancel, clear).
// Then the checks (checks.ts) grade the run, and report.ts saves it + rebuilds the summary / README table.
import { config } from "dotenv";
config({ path: ".env.local", quiet: true });
process.env.DEBUG ??= "false";
process.env.GUARD_LOG ??= "quiet";
process.env.OPEN_HOURS_TEST_TIME ??= "13:00"; // restaurants open, whatever the real clock says

import { writeFileSync } from "node:fs";
import { loadIntents, pickIntents, type Intent } from "./data";
import { grade, loadCheckContext, type CheckContext } from "./checks";
import { nextUserMessage, type Rule } from "./fake-user";
import { loadResults, pendingIntents, printSummary, reportPath, saveEntry, summarize, toMarkdown, type ResultsFile } from "./report";
import { DAILY_LIMIT, EvalSession, loadRunnerDeps, type IntentRun } from "./runner";

const PAUSE_MS = Number(process.env.EVAL_PAUSE_MS ?? 4000); // between turns and intents (free-tier rate limit)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const short = (s: string, n = 220) => s.replace(/\s+/g, " ").slice(0, n);
type Deps = Awaited<ReturnType<typeof loadRunnerDeps>>;

/** One intent, start to finish. Never throws: trouble outside the model is recorded as an error. */
export async function runIntent(deps: Deps, intent: Intent): Promise<IntentRun> {
  const t0 = Date.now();
  const base = { id: intent.id, text: intent.text, profile: intent.profile, expect: intent.expect };
  let s: EvalSession | undefined;
  try {
    s = await EvalSession.start(deps, intent);
    const rules: Rule[] = [];
    let say = intent.text;
    let stop = "";
    for (;;) {
      if (s.turns.length) await sleep(PAUSE_MS);
      const turn = await s.say(say);
      const trace = turn.tools.map((c) => (c.ok ? c.name : `${c.name}!${c.code}`)).join(", ") || "no tools";
      console.log(`   ${turn.n}. you: ${say}`);
      console.log(`      genie (${(turn.ms / 1000).toFixed(1)} s) [${trace}]: ${short(turn.reply) || turn.error}`);
      const cartItems = (await s.cart()).items.length;
      const next = nextUserMessage({ expect: intent.expect, turns: s.turns, rulesUsed: rules, cartItems });
      if ("stop" in next) {
        stop = next.stop;
        break;
      }
      rules.push(next.rule);
      say = next.say;
    }
    const cart = await s.cart();
    const orders = await s.orders();
    const cleanup = await s.cleanup();
    const run: IntentRun = {
      ...base,
      turns: s.turns,
      rules,
      stop,
      final_cart: { restaurant: cart.restaurant, items: cart.items.map((x) => ({ dish_id: x.dish_id, name: x.name, quantity: x.quantity, unit_price: x.unit_price })), total: cart.total },
      orders: orders.map((o) => ({ order_id: o.order_id, status: o.status, total: o.total, items: o.items })),
      cleanup,
      ms: Date.now() - t0,
      ...(s.turns.some((t) => t.error) ? { error: s.turns.find((t) => t.error)!.error } : {}),
    };
    console.log(`   => stop: ${stop} | cart: ${run.final_cart.items.map((x) => `${x.quantity}x ${x.name}`).join(", ") || "empty"} | orders: ${run.orders.map((o) => `${o.order_id} Rs ${o.total}`).join(", ") || "none"} | ${(run.ms / 1000).toFixed(1)} s${run.error ? ` | ERROR ${run.error}` : ""}`);
    return run;
  } catch (e) {
    const cleanup = s ? await s.cleanup().catch(() => ({ cancelled: 0 })) : { cancelled: 0 };
    const run: IntentRun = { ...base, turns: s?.turns ?? [], rules: [], stop: "error", final_cart: { restaurant: null, items: [], total: 0 }, orders: [], cleanup, ms: Date.now() - t0, error: String(e).slice(0, 300) };
    console.log(`   ERROR ${run.error}`);
    return run;
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const flag = (f: string) => {
    const k = argv.indexOf(f);
    return k >= 0 ? argv[k + 1] : undefined;
  };
  const label = flag("--label") ?? new Date().toISOString().slice(0, 10); // e.g. 2026-12-26, or --label before
  if (!/^[\w.-]+$/.test(label)) throw new Error(`bad --label: ${label}`);
  const resume = argv.includes("--resume");

  const deps = await loadRunnerDeps();
  const { genieModel } = await import("../../src/lib/genie/model");
  const model = genieModel().id;
  const { isClearYes } = await import("../../src/lib/genie/yes-gate");
  const ctx: CheckContext = loadCheckContext(isClearYes);

  const file: ResultsFile = loadResults(label) ?? { label, model, clock_ist: process.env.OPEN_HOURS_TEST_TIME!, updated: "", entries: [] };
  if (file.model !== model) console.log(`note: ${label}.json was made with ${file.model}, now running ${model}`);
  const { todo: intents, done } = pendingIntents(file, pickIntents(loadIntents(), argv), resume);
  console.log(`evals "${label}": ${intents.length} intent(s) to run${resume ? ` (--resume: ${done} already done)` : ""}, model ${model}, clock ${process.env.OPEN_HOURS_TEST_TIME} IST\n`);

  for (const [i, intent] of intents.entries()) {
    if (i) await sleep(PAUSE_MS);
    console.log(`#${intent.id} [${intent.profile.city}, ${intent.profile.diet}${intent.profile.allergens.length ? `, no ${intent.profile.allergens.join("/")}` : ""}] "${intent.text}"  expect: ${Object.keys(intent.expect).join(", ")}`);
    const run = await runIntent(deps, intent);
    const g = grade(run, ctx);
    saveEntry(file, { run, graded: g }); // saved after every intent: nothing lost if we stop here
    for (const c of g.checks) console.log(`   ${c.pass ? "ok  " : "FAIL"} ${c.name}: ${c.reason}`);
    for (const v of g.violations) console.log(`   VIOLATION ${v.rule}: ${v.detail}`);
    for (const n of g.notes) console.log(`   note: ${n}`);
    console.log(`   => ${g.status}\n`);
    if (run.error && DAILY_LIMIT.test(run.error)) {
      const left = intents.length - i - 1;
      console.log(`STOPPED: the model's daily free-tier limit is used up (${run.error.slice(0, 120)}...).\n${left} intent(s) not run. Finish later with: npm run evals -- --label ${label} --resume\n`);
      break;
    }
  }

  const summary = summarize(file.entries);
  writeFileSync(reportPath(label), toMarkdown(file, summary));
  printSummary(summary);
  console.log(`\nsaved evals/results/${label}.json + ${label}.md (${file.entries.length} intent(s) in the file)`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
