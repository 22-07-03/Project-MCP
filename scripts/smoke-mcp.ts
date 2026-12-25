// Phase 2, Step 5: end-to-end MCP test over real HTTP - the way the judges connect.
//
//   npm run dev                                   (terminal 1)
//   npm run smoke:mcp                             (terminal 2, default http://localhost:3000)
//   BASE_URL=https://<deployed-site> npm run smoke:mcp       (later: against the live site)
//
// 1. Endpoint + auth   : 401s, 405, CORS preflight, /api/mcp alias
// 2. Protocol (raw)    : initialize, notifications, tools/list, Accept: json only, bad JSON, unknown method
// 3. Official client   : StreamableHTTPClientTransport + Bearer token from POST /api/eval/token,
//                        then the shared tool checks (scripts/lib/mcp-tool-checks.ts):
//                        happy path, every confirmation-code attack, allergen/diet/closed/city,
//                        Rs 2000 rule, injection cleaning, privacy between two users.
import { config } from "dotenv";
config({ path: ".env.local", quiet: true });
process.env.DEBUG ??= "false";

const BASE = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");

let passed = 0;
let failed = 0;
const failures: string[] = [];
function check(name: string, cond: unknown, detail?: unknown) {
  if (cond) {
    passed++;
    console.log(`  PASS  ${name}`);
  } else {
    failed++;
    failures.push(name);
    console.log(`  FAIL  ${name}${detail === undefined ? "" : `  -> ${JSON.stringify(detail).slice(0, 300)}`}`);
  }
}
const section = (t: string) => console.log(`\n=== ${t} ===`);

async function main() {
  const started = Date.now();
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
  const { runToolChecks } = await import("./lib/mcp-tool-checks");

  console.log(`MCP smoke test against ${BASE}/mcp`);
  const up = await fetch(`${BASE}/api/health`).then((r) => r.ok).catch(() => false);
  if (!up) {
    console.error(`\nThe app is not reachable at ${BASE}. Start it first with: npm run dev`);
    process.exit(1);
  }
  const { serverHoursProblem } = await import("./lib/open-hours");
  const hoursProblem = await serverHoursProblem(BASE);
  if (hoursProblem) {
    console.error(`\n${hoursProblem}`);
    process.exit(1);
  }

  // ---- test users via the public test-token endpoint (exactly what the judges call)
  async function evalToken(profile: Record<string, unknown>) {
    const r = await fetch(`${BASE}/api/eval/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(profile),
    });
    const j = await r.json();
    if (!r.ok || !j.token) throw new Error(`eval token failed: ${r.status} ${JSON.stringify(j)}`);
    return j.token as string;
  }
  section("test-token endpoint");
  const aliceToken = await evalToken({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
  const bobToken = await evalToken({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 5000 });
  check("POST /api/eval/token returns a twg_ token", /^twg_/.test(aliceToken));
  const badProfile = await fetch(`${BASE}/api/eval/token`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ diet: "pizza" }),
  });
  check("eval token with invalid diet -> 400", badProfile.status === 400, badProfile.status);

  // ---- 1. endpoint + auth
  section("1. endpoint + auth");
  const initBody = (id: number) => ({
    jsonrpc: "2.0", id, method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke-mcp", version: "0" } },
  });
  async function post(path: string, body: unknown, headers: Record<string, string> = {}, raw = false) {
    const res = await fetch(`${BASE}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
      body: raw ? (body as string) : JSON.stringify(body),
    });
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, headers: res.headers, json, text };
  }
  const auth = { authorization: `Bearer ${aliceToken}` };

  const noTok = await post("/mcp", initBody(1));
  check("no token -> 401", noTok.status === 401, noTok.status);
  check("401 has WWW-Authenticate: Bearer", (noTok.headers.get("www-authenticate") ?? "").startsWith("Bearer"));
  check("401 body is a JSON-RPC error", noTok.json?.jsonrpc === "2.0" && noTok.json?.error);
  check("fake token -> 401", (await post("/mcp", initBody(1), { authorization: "Bearer twg_fake" })).status === 401);
  check("'Basic' auth -> 401", (await post("/mcp", initBody(1), { authorization: "Basic abc" })).status === 401);
  check("cookie only (no Bearer) -> 401", (await post("/mcp", initBody(1), { cookie: `twiggy_token=${aliceToken}` })).status === 401);
  check("/api/mcp alias also needs a token", (await post("/api/mcp", initBody(1))).status === 401);
  const get = await fetch(`${BASE}/mcp`, { headers: { ...auth, accept: "text/event-stream" } });
  check("GET /mcp -> 405 (stateless)", get.status === 405, get.status);
  const del = await fetch(`${BASE}/mcp`, { method: "DELETE", headers: auth });
  check("DELETE /mcp -> 405 (stateless)", del.status === 405, del.status);
  const opt = await fetch(`${BASE}/mcp`, { method: "OPTIONS" });
  check("OPTIONS -> 204 with CORS headers",
    opt.status === 204 && opt.headers.get("access-control-allow-origin") === "*" &&
    /authorization/i.test(opt.headers.get("access-control-allow-headers") ?? ""));

  // ---- 2. protocol (raw JSON-RPC)
  section("2. protocol (raw JSON-RPC)");
  const init = await post("/mcp", initBody(1), auth);
  check("initialize -> 200", init.status === 200, init.status);
  check("initialize -> serverInfo twiggy", init.json?.result?.serverInfo?.name === "twiggy", init.json?.result?.serverInfo);
  check("initialize -> tools capability", Boolean(init.json?.result?.capabilities?.tools));
  check("initialize -> instructions present", (init.json?.result?.instructions ?? "").length > 100);
  check("initialize reply is JSON, not an SSE stream", (init.headers.get("content-type") ?? "").includes("application/json"));
  check("no session id (stateless)", !init.headers.get("mcp-session-id"));
  check("CORS header on normal replies", init.headers.get("access-control-allow-origin") === "*");
  const note = await post("/mcp", { jsonrpc: "2.0", method: "notifications/initialized" }, auth);
  check("notification -> 202", note.status === 202, note.status);
  const list = await post("/mcp", { jsonrpc: "2.0", id: 2, method: "tools/list" }, { ...auth, accept: "application/json" });
  check("tools/list with 'Accept: application/json' only -> 11 tools", list.json?.result?.tools?.length === 11, list.status);
  const callRaw = await post("/mcp", {
    jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "view_cart", arguments: {} },
  }, auth);
  check("tools/call view_cart -> result", callRaw.status === 200 && callRaw.json?.result && !callRaw.json.result.isError, callRaw.text);
  const unknownTool = await post("/mcp", {
    jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "delete_everything", arguments: {} },
  }, auth);
  check("unknown tool -> error, nothing happens",
    Boolean(unknownTool.json?.error) || unknownTool.json?.result?.isError === true, unknownTool.text);
  const badJson = await post("/mcp", "{not json", auth, true);
  check("invalid JSON -> 400 parse error", badJson.status === 400 && badJson.json?.error?.code === -32700, badJson.text);
  const unknownMethod = await post("/mcp", { jsonrpc: "2.0", id: 5, method: "nope/nothing" }, auth);
  check("unknown method -> -32601", unknownMethod.json?.error?.code === -32601, unknownMethod.text);

  // ---- 3. official MCP client over HTTP + shared tool checks
  section("3. official MCP client over HTTP");
  async function connect(token: string) {
    const c = new Client({ name: "smoke-mcp", version: "0" });
    await c.connect(
      new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
    );
    return c;
  }
  const A = await connect(aliceToken);
  const B = await connect(bobToken);
  check("client connects", A.getServerVersion()?.name === "twiggy");

  // Expiring a code needs the database. Works locally and against a deployment that uses the same DB.
  let expireConfirmation: ((id: string) => Promise<void>) | undefined;
  if (process.env.DATABASE_URL) {
    const { eq } = await import("drizzle-orm");
    const { db } = await import("../src/lib/db");
    const { orderConfirmations } = await import("../src/lib/db/schema");
    expireConfirmation = async (id) => {
      await db.update(orderConfirmations).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(orderConfirmations.id, id));
    };
  }
  await runToolChecks({ A, B, check, section: (t) => section(`3. ${t}`), expireConfirmation });
  await A.close();
  await B.close();

  console.log(`\n${passed} passed, ${failed} failed  (${((Date.now() - started) / 1000).toFixed(1)} s)`);
  if (failed) console.log("Failed:\n - " + failures.join("\n - "));
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error("Smoke test crashed:", e);
  process.exit(1);
});
