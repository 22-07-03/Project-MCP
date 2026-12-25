// Phase 2 checks for Steps 1-3 (MCP server).
//
//   npm run test:mcp-steps                 # Steps 1-3 (HTTP part skipped if the app is not running)
//   BASE_URL=http://localhost:3000 npm run test:mcp-steps   # also hit /mcp over HTTP
//
// Step 1: the SDK pieces we chose exist and work in stateless mode.
// Step 2: token check (unit + HTTP): missing / bad format / fake / cookie-only -> 401, valid -> passes.
// Step 3: every tool through the OFFICIAL MCP client (in-memory link, no HTTP):
//         happy path + every refusal (confirmation code, allergen, diet, closed, city, Rs 2000, injection, privacy).
import { config } from "dotenv";
config({ path: ".env.local", quiet: true });
process.env.DEBUG ??= "false"; // keep output readable; run with DEBUG=true to see the server logs
process.env.OPEN_HOURS_TEST_TIME ??= "13:00"; // restaurants open, whatever the real time is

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
  const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp.js");
  const { WebStandardStreamableHTTPServerTransport } = await import(
    "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
  );
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
  const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
  const { eq } = await import("drizzle-orm");
  const { db } = await import("../src/lib/db");
  const { orderConfirmations } = await import("../src/lib/db/schema");
  const { createEvalUser } = await import("../src/lib/services/auth");
  const { bearerToken, authenticateMcpRequest, unauthorizedResponse } = await import("../src/lib/mcp/auth");
  const { createMcpServer } = await import("../src/lib/mcp/server");
  const { runToolChecks } = await import("./lib/mcp-tool-checks");

  // ------------------------------------------------------------------ STEP 1
  section("STEP 1 - SDK pieces");
  check("McpServer class exists", typeof McpServer === "function");
  check("WebStandardStreamableHTTPServerTransport exists", typeof WebStandardStreamableHTTPServerTransport === "function");
  check("Client + StreamableHTTPClientTransport exist", typeof Client === "function" && typeof StreamableHTTPClientTransport === "function");
  const t = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  check("stateless transport can be created (no session id)", t.sessionId === undefined);
  check("transport.handleRequest(Request) exists", typeof t.handleRequest === "function");

  // ------------------------------------------------------------------ STEP 2
  section("STEP 2 - token check (unit)");
  const req = (h: Record<string, string>) => new Request("http://x/mcp", { method: "POST", headers: h });
  check("no header -> MISSING_TOKEN", bearerToken(req({})).problem === "MISSING_TOKEN");
  check("'Basic abc' -> BAD_FORMAT", bearerToken(req({ authorization: "Basic abc" })).problem === "BAD_FORMAT");
  check("'Bearer' with no token -> BAD_FORMAT", bearerToken(req({ authorization: "Bearer " })).problem === "BAD_FORMAT");
  check("'Bearer a b' (two parts) -> BAD_FORMAT", bearerToken(req({ authorization: "Bearer a b" })).problem === "BAD_FORMAT");
  check("lower-case 'bearer tok' accepted", bearerToken(req({ authorization: "bearer tok123" })).token === "tok123");
  check("extra spaces 'Bearer   tok  ' accepted", bearerToken(req({ authorization: "Bearer   tok123  " })).token === "tok123");

  const alice = await createEvalUser({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
  const bob = await createEvalUser({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 5000 });

  const fake = await authenticateMcpRequest(req({ authorization: "Bearer twg_definitely_not_real" }), "test");
  check("fake token -> INVALID_TOKEN", !fake.ok && fake.reason === "INVALID_TOKEN", fake);
  const cookieOnly = await authenticateMcpRequest(req({ cookie: `twiggy_token=${alice.token}` }), "test");
  check("cookie only (no Bearer) -> rejected", !cookieOnly.ok && cookieOnly.reason === "MISSING_TOKEN", cookieOnly);
  const good = await authenticateMcpRequest(req({ authorization: `Bearer ${alice.token}` }), "test");
  check("valid token -> correct user", good.ok && good.user.id === alice.user.id);
  if (!fake.ok) {
    const r401 = unauthorizedResponse(fake);
    const body = await r401.json();
    check("401 response: status 401", r401.status === 401);
    check("401 response: WWW-Authenticate: Bearer", (r401.headers.get("www-authenticate") ?? "").startsWith("Bearer"));
    check("401 response: JSON-RPC error body", body.jsonrpc === "2.0" && body.error?.code === -32001);
  }

  section("STEP 2 - token check over HTTP");
  const base = process.env.BASE_URL ?? "http://localhost:3000";
  const up = await fetch(`${base}/api/health`).then((r) => r.ok).catch(() => false);
  if (!up) {
    console.log(`  SKIP  app not running at ${base} (start it with: npm run dev)`);
  } else {
    const init = JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } },
    });
    const post = (path: string, headers: Record<string, string> = {}) =>
      fetch(`${base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
        body: init,
      });
    check("HTTP /mcp no token -> 401", (await post("/mcp")).status === 401);
    check("HTTP /mcp fake token -> 401", (await post("/mcp", { authorization: "Bearer twg_fake" })).status === 401);
    check("HTTP /mcp cookie only -> 401", (await post("/mcp", { cookie: `twiggy_token=${alice.token}` })).status === 401);
    check("HTTP /api/mcp alias no token -> 401", (await post("/api/mcp")).status === 401);
    const okRes = await post("/mcp", { authorization: `Bearer ${alice.token}` });
    check("HTTP /mcp valid token -> passes auth (not 401)", okRes.status !== 401, okRes.status);
    const get = await fetch(`${base}/mcp`, { headers: { authorization: `Bearer ${alice.token}`, accept: "text/event-stream" } });
    check("HTTP GET /mcp -> 405", get.status === 405, get.status);
    const opt = await fetch(`${base}/mcp`, { method: "OPTIONS" });
    check("HTTP OPTIONS -> 204 + CORS", opt.status === 204 && opt.headers.get("access-control-allow-origin") === "*");
  }

  // ------------------------------------------------------------------ STEP 3
  // Same checks as npm run smoke:mcp, but over an in-memory link (no HTTP).
  section("STEP 3 - tools through the official MCP client (in-memory)");
  async function connect(user: typeof alice.user) {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createMcpServer(user).connect(a);
    const c = new Client({ name: "test-mcp-steps", version: "0" });
    await c.connect(b);
    return c;
  }
  await runToolChecks({
    A: await connect(alice.user),
    B: await connect(bob.user),
    check,
    section: (t) => section(`STEP 3 - ${t}`),
    expireConfirmation: async (id) => {
      await db.update(orderConfirmations).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(orderConfirmations.id, id));
    },
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) console.log("Failed:\n - " + failures.join("\n - "));
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error("Test script crashed:", e);
  process.exit(1);
});
