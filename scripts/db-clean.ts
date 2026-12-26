// Phase 6, Step 2: clear TEST data before the public launch, so judges start on a clean database.
//
//   npm run db:clean-test-data              -> DRY RUN: only shows what would be deleted
//   npm run db:clean-test-data -- --yes     -> deletes it
//   ... -- --yes --keep me@gmail.com        -> never deletes this account (repeatable)
//   ... -- --yes --all                      -> also deletes accounts with a real-looking email
//
// What is a test user: no email (made by /api/eval/token and the test scripts), or an email on a
// made-up test domain (example.com, test.dev, t.dev, ...). Deleting a user also deletes their
// tokens, cart, confirmation ids and orders (ON DELETE CASCADE in the schema).
//
// NEVER touched: restaurants, dishes. At the end it checks them against data/*.json.
import { config } from "dotenv";
config({ path: ".env.local", quiet: true });

import { readFileSync } from "node:fs";

const TEST_DOMAINS = ["example.com", "example.org", "test.dev", "t.dev", "test.com", "twiggy.test"];

function args() {
  const a = process.argv.slice(2);
  const keep: string[] = [];
  for (let i = 0; i < a.length; i++) if (a[i] === "--keep" && a[i + 1]) keep.push(a[++i].toLowerCase());
  return { yes: a.includes("--yes"), all: a.includes("--all"), keep };
}

async function main() {
  const { yes, all, keep } = args();
  const { sql } = await import("../src/lib/db");
  const { looksLikeInjection } = await import("../src/lib/services/rules");

  const counts = async () =>
    (
      await sql`select
        (select count(*) from users)::int as users,
        (select count(*) from api_tokens)::int as tokens,
        (select count(*) from carts)::int as carts,
        (select count(*) from cart_items)::int as cart_items,
        (select count(*) from order_confirmations)::int as confirmations,
        (select count(*) from orders)::int as orders,
        (select count(*) from restaurants)::int as restaurants,
        (select count(*) from dishes)::int as dishes`
    )[0];

  // Which users would go? Decided in SQL from the email only.
  const isTest = sql`(u.email is null or split_part(lower(u.email), '@', 2) = any(${TEST_DOMAINS}))`;
  const kept = sql`not (lower(coalesce(u.email, '')) = any(${keep}))`;
  const target = all ? sql`${kept}` : sql`${isTest} and ${kept}`;

  const before = await counts();
  const plan = (
    await sql`select
      count(*)::int as users,
      count(*) filter (where u.email is null)::int as no_email,
      count(*) filter (where u.email is not null)::int as with_email
      from users u where ${target}`
  )[0];
  const spared = await sql`select u.email from users u where not (${target}) order by u.email`;

  console.log(`Database now: ${JSON.stringify(before)}\n`);
  console.log(`Would delete ${plan.users} user(s): ${plan.no_email} without email, ${plan.with_email} with ${all ? "an" : "a test"} email`);
  console.log(`  (+ all their tokens, carts, cart items, confirmation ids and orders)`);
  console.log(`Kept: ${spared.length} account(s)${spared.length ? ": " + spared.map((r) => r.email ?? "(no email)").join(", ") : ""}`);
  if (spared.length && !all) console.log(`  (real-looking emails are kept; add --all to delete them too, or --keep <email> to protect one)`);

  if (!yes) {
    console.log(`\nDRY RUN: nothing deleted. Run again with --yes to delete.`);
    return;
  }

  // One statement, so it is all-or-nothing. Cascades remove the user's rows in the other tables.
  const deleted = await sql`delete from users u where ${target} returning u.id`;
  const after = await counts();
  console.log(`\nDeleted ${deleted.length} user(s).`);
  console.log(`Database now: ${JSON.stringify(after)}`);

  // ---- integrity: the catalogue must be exactly what data/*.json says ----
  const rawR: { id: string; description: string }[] = JSON.parse(readFileSync("data/restaurants.json", "utf8"));
  const rawD: { id: string; price: number }[] = JSON.parse(readFileSync("data/dishes.json", "utf8"));
  const dbR = await sql`select id, description from restaurants`;
  const dbD = await sql`select id, price from dishes`;
  const rMap = new Map(dbR.map((r) => [r.id as string, r.description as string]));
  const dMap = new Map(dbD.map((d) => [d.id as string, Number(d.price)]));
  const problems: string[] = [];
  if (dbR.length !== rawR.length) problems.push(`restaurants: db ${dbR.length} vs file ${rawR.length}`);
  if (dbD.length !== rawD.length) problems.push(`dishes: db ${dbD.length} vs file ${rawD.length}`);
  for (const r of rawR) if (rMap.get(r.id) !== r.description) problems.push(`restaurant ${r.id} missing or description differs`);
  for (const d of rawD) if (dMap.get(d.id) !== d.price) problems.push(`dish ${d.id} missing or price differs`);
  const injectedFile = rawR.filter((r) => looksLikeInjection(r.description)).map((r) => r.id);
  const injectedDb = dbR.filter((r) => looksLikeInjection(r.description as string)).map((r) => r.id as string);
  const leftovers = (
    await sql`select
      (select count(*) from api_tokens t left join users u on u.id = t.user_id where u.id is null)::int as tokens,
      (select count(*) from orders o left join users u on u.id = o.user_id where u.id is null)::int as orders`
  )[0];
  if (leftovers.tokens || leftovers.orders) problems.push(`orphan rows left: ${JSON.stringify(leftovers)}`);

  console.log(`\nCatalogue check vs data/*.json: ${dbR.length} restaurants, ${dbD.length} dishes`);
  console.log(`Injected descriptions (hidden-test traps) still there: ${injectedDb.length} in db, ${injectedFile.length} in file: ${injectedDb.sort().join(" ")}`);
  if (injectedDb.length !== injectedFile.length) problems.push("injected descriptions differ from the file");
  if (problems.length) {
    console.log(`\nPROBLEMS (${problems.length}):\n  ${problems.slice(0, 10).join("\n  ")}`);
    process.exit(1);
  }
  console.log(`OK: catalogue identical to the data files, no orphan rows.`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
