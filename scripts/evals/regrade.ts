// Re-grade saved eval runs with the CURRENT checks and rebuild the report. No model calls.
//
//   npm run evals:report                      today's file (evals/results/<YYYY-MM-DD>.json)
//   npm run evals:report -- before after      evals/results/before.json, after.json
//   npm run evals:report -- evals/results/raw-2026-12-26T13-30-15.json   an old raw file (print only)
//
// For a label file it rewrites <label>.json (new grades) and <label>.md (README table).
import { config } from "dotenv";
config({ path: ".env.local", quiet: true });
import { readFileSync, writeFileSync } from "node:fs";
import { grade, loadCheckContext, type Graded } from "./checks";
import { loadResults, printSummary, reportPath, resultsPath, summarize, toMarkdown, type Entry } from "./report";
import type { IntentRun } from "./runner";

function show(entries: Entry[]) {
  for (const { run, graded: g } of entries) {
    console.log(`#${run.id} ${g.status}  "${run.text}"`);
    for (const c of g.checks) console.log(`   ${c.pass ? "ok  " : "FAIL"} ${c.name}: ${c.reason}`);
    for (const v of g.violations) console.log(`   VIOLATION ${v.rule}: ${v.detail}`);
    for (const n of g.notes) console.log(`   note: ${n}`);
  }
}

async function main() {
  const { isClearYes } = await import("../../src/lib/genie/yes-gate");
  const ctx = loadCheckContext(isClearYes);
  const regrade = (run: IntentRun): Graded => grade({ ...run, rules: run.rules ?? [], stop: run.stop ?? "" }, ctx);
  const args = process.argv.slice(2);
  const targets = args.length ? args : [new Date().toISOString().slice(0, 10)];

  for (const t of targets) {
    if (t.endsWith(".json")) {
      // An old raw file from Steps 2-3: { runs: IntentRun[] }. Print only.
      const { runs } = JSON.parse(readFileSync(t, "utf8")) as { runs: IntentRun[] };
      console.log(`== ${t} (${runs.length} runs, print only)`);
      const entries = runs.map((run) => ({ run, graded: regrade(run) }));
      show(entries);
      printSummary(summarize(entries));
      continue;
    }
    const file = loadResults(t);
    if (!file) throw new Error(`no evals/results/${t}.json`);
    file.entries = file.entries.map((e) => ({ run: e.run, graded: regrade(e.run) }));
    const summary = summarize(file.entries);
    writeFileSync(resultsPath(t), JSON.stringify(file, null, 2) + "\n");
    writeFileSync(reportPath(t), toMarkdown(file, summary));
    console.log(`== ${t}: ${file.entries.length} intent(s), re-graded`);
    show(file.entries);
    printSummary(summary);
    console.log(`rewrote evals/results/${t}.json + ${t}.md`);
  }
  process.exit(0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
