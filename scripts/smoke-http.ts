// HTTP check of the REST API against a running server (local or deployed).
// Run: BASE_URL=http://localhost:3000 npm run smoke:http
const BASE = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, info?: unknown) {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${!ok && info !== undefined ? `  -> ${JSON.stringify(info).slice(0, 300)}` : ""}`);
}

async function call(method: string, path: string, opts: { token?: string; body?: unknown; cookie?: string } = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.cookie) headers.Cookie = opts.cookie;
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text.slice(0, 200) };
  }
  return { status: res.status, json, setCookie: res.headers.get("set-cookie") };
}

async function main() {
  console.log(`Testing ${BASE}\n`);
  const { serverHoursProblem } = await import("./lib/open-hours");
  const hoursProblem = await serverHoursProblem(BASE);
  if (hoursProblem) {
    console.error(hoursProblem);
    process.exit(1);
  }

  const tok = await call("POST", "/api/eval/token", {
    body: { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 },
  });
  check("POST /api/eval/token returns a token", tok.status === 200 && typeof tok.json.token === "string", tok);
  const token: string = tok.json.token;

  // Phase 6 Step 1: /api/eval/token is open to the internet, so junk must be refused politely.
  const health = await call("GET", "/api/health");
  check(
    "GET /api/health: db counts, model, no secret values",
    health.status === 200 &&
      health.json.database?.restaurants === 120 &&
      health.json.database?.dishes === 3000 &&
      typeof health.json.llm?.key_set === "boolean" &&
      !/postgres|AIza|gsk_|npg_/.test(JSON.stringify(health.json)),
    health,
  );
  const badDiet = await call("POST", "/api/eval/token", { body: { diet: "carnivore", city: "Pune" } });
  check("eval token: unknown diet -> 400 with a message", badDiet.status === 400 && !!badDiet.json.error?.message, badDiet);
  const badCity = await call("POST", "/api/eval/token", { body: { diet: "veg", city: "Atlantis" } });
  check("eval token: unknown city -> 400", badCity.status === 400, badCity);
  const notJson = await fetch(`${BASE}/api/eval/token`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{oops" });
  check("eval token: broken JSON -> 400", notJson.status === 400, notJson.status);
  const longAllergen = await call("POST", "/api/eval/token", { body: { diet: "veg", city: "Pune", allergens: ["x".repeat(41)] } });
  check("eval token: 41-char allergen name -> 400", longAllergen.status === 400, longAllergen);
  const huge = await call("POST", "/api/eval/token", { body: { diet: "veg", city: "Pune", name: "x".repeat(70_000) } });
  check("eval token: 70 KB body -> 413", huge.status === 413 && huge.json.error?.code === "BODY_TOO_LARGE", huge);
  const minimal = await call("POST", "/api/eval/token", { body: { diet: "jain", city: "chennai" } });
  check("eval token: only diet + city (budget/allergens default) -> token", minimal.status === 200 && typeof minimal.json.token === "string", minimal);

  check("no token -> 401", (await call("GET", "/api/cart")).status === 401);
  check("bad token -> 401", (await call("GET", "/api/cart", { token: "twg_nope" })).status === 401);

  const s = await call("GET", "/api/restaurants?max_price=300&min_spice=4&max_eta_minutes=40", { token });
  const dishes = (s.json.restaurants ?? []).flatMap((r: any) => r.top_matching_dishes);
  check(
    "search: veg, no peanut, <=300, spicy, <=40 min",
    s.status === 200 &&
      dishes.length > 0 &&
      dishes.every(
        (d: any) => d.veg_type === "veg" && !d.allergens.includes("peanut") && d.price <= 300 && d.spice_level >= 4 && d.eta_minutes <= 40,
      ),
    s.json,
  );

  const menu = await call("GET", "/api/restaurants/R001/menu", { token });
  check("menu R001 has 25 dishes", menu.status === 200 && menu.json.dishes?.length === 25, menu.json);

  const add = await call("POST", "/api/cart/items", { token, body: { dish_id: "D0001", quantity: 2 } });
  check("add D0001 x2", add.status === 200 && add.json.cart?.total === 686, add.json);

  const noId = await call("POST", "/api/orders", { token, body: {} });
  check("place without confirmation id is refused", noId.status === 400 && noId.json.error?.code === "CONFIRMATION_REQUIRED", noId.json);

  const pv = await call("POST", "/api/orders/preview", { token });
  check("preview returns confirmation id", pv.status === 200 && pv.json.confirmation_id?.startsWith("cnf_"), pv.json);

  const placed = await call("POST", "/api/orders", { token, body: { confirmation_id: pv.json.confirmation_id } });
  check("place with confirmation id", placed.status === 201 && placed.json.status === "PLACED", placed.json);

  const tr = await call("GET", `/api/orders/${placed.json.order_id}`, { token });
  check("track order", tr.status === 200 && typeof tr.json.status === "string", tr.json);

  const email = `smoke${Date.now()}@example.com`;
  const su = await call("POST", "/api/auth/signup", {
    body: { email, password: "secret123", name: "Smoke", city: "Mumbai", diet: "jain", allergens: ["Peanuts"], budget: 400 },
  });
  check("signup normalises profile", su.status === 201 && su.json.user?.allergens?.[0] === "peanut" && su.json.user?.diet === "jain", su.json);
  const cookie = su.setCookie?.split(";")[0] ?? "";
  const prof = await call("GET", "/api/profile", { cookie });
  check("profile via session cookie", prof.status === 200 && prof.json.email === email, prof.json);

  const li = await call("POST", "/api/auth/login", { body: { email, password: "wrong-password" } });
  check("wrong password -> 401", li.status === 401);
  const upd = await call("PUT", "/api/profile", { cookie, body: { budget: 750, allergens: ["soy"] } });
  check("update profile", upd.status === 200 && upd.json.budget === 750 && upd.json.allergens[0] === "soy", upd.json);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error("HTTP smoke test crashed:", e);
  process.exit(1);
});
