// Shared HTTP handler for /mcp (and the /api/mcp alias).
//
// Request flow:
//   1. OPTIONS        -> CORS preflight, no auth (browsers send it without headers)
//   2. auth           -> Bearer token must belong to a user, else 401   (Step 2)
//   3. GET / DELETE   -> 405: stateless server, no stream/session to open/close
//   4. POST           -> fresh McpServer for this user + stateless transport, JSON reply (Step 4)
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createLogger, requestId } from "@/lib/debug";
import { authenticateMcpRequest, unauthorizedResponse } from "./auth";
import { createMcpServer } from "./server";

const log = createLogger("mcp:http");

/** One-line description of the JSON-RPC message(s) for the debug log, e.g. "tools/call add_to_cart". */
function describeRpc(body: unknown): { calls: string[] } {
  const msgs = Array.isArray(body) ? body : [body];
  return {
    calls: msgs.map((m) => {
      const msg = (m ?? {}) as { method?: string; id?: unknown; params?: { name?: string } };
      if (!msg.method) return "(response/unknown)";
      const tool = msg.method === "tools/call" && msg.params?.name ? ` ${msg.params.name}` : "";
      return `${msg.method}${tool}${msg.id === undefined ? " (notification)" : ` #${String(msg.id)}`}`;
    }),
  };
}

export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, GET, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, Mcp-Protocol-Version, WWW-Authenticate",
  "Access-Control-Max-Age": "86400",
};

function withCors(res: Response): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

function jsonRpcError(status: number, code: number, message: string, extraHeaders: HeadersInit = {}): Response {
  return Response.json({ jsonrpc: "2.0", error: { code, message }, id: null }, { status, headers: extraHeaders });
}

export function handleMcpOptions(): Response {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function handleMcpRequest(req: Request): Promise<Response> {
  const rid = requestId();
  const started = Date.now();
  const path = new URL(req.url).pathname;
  log.debug(`[${rid}] --> ${req.method} ${path}`, {
    accept: req.headers.get("accept"),
    contentType: req.headers.get("content-type"),
    protocolVersion: req.headers.get("mcp-protocol-version"),
    userAgent: req.headers.get("user-agent"),
  });

  try {
    // ---- Step 2: authentication ----
    const auth = await authenticateMcpRequest(req, rid);
    if (!auth.ok) {
      log.debug(`[${rid}] <-- 401 ${auth.reason} (${Date.now() - started} ms)`);
      return withCors(unauthorizedResponse(auth));
    }

    // ---- Stateless server: nothing to stream or close ----
    if (req.method === "GET" || req.method === "DELETE") {
      log.debug(`[${rid}] <-- 405 ${req.method} not supported in stateless mode`);
      return withCors(
        jsonRpcError(405, -32000, `Method not allowed: ${req.method}. This server is stateless; use POST.`, {
          Allow: "POST, OPTIONS",
        }),
      );
    }

    // ---- Step 4: hand the JSON-RPC message(s) to a fresh MCP server for this user ----
    const raw = await req.text();
    let body: unknown;
    try {
      body = raw ? JSON.parse(raw) : undefined;
    } catch {
      log.warn(`[${rid}] <-- 400 body is not valid JSON`);
      return withCors(jsonRpcError(400, -32700, "Parse error: request body must be valid JSON."));
    }
    log.debug(`[${rid}] rpc`, describeRpc(body));

    // Some simple clients (curl, scripts) send only "Accept: application/json". We always answer with
    // plain JSON (enableJsonResponse), so fill in the header the SDK insists on instead of failing with 406.
    const accept = req.headers.get("accept") ?? "";
    const headers = new Headers(req.headers);
    if (!accept.includes("application/json") || !accept.includes("text/event-stream")) {
      log.debug(`[${rid}] normalising Accept header`, { was: accept || "(none)" });
      headers.set("accept", "application/json, text/event-stream");
    }
    if (!headers.get("content-type")) headers.set("content-type", "application/json");
    const forwarded = new Request(req.url, { method: "POST", headers, body: raw });

    const server = createMcpServer(auth.user);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined, // stateless: every request stands alone, the token says who it is
      enableJsonResponse: true, // plain JSON replies, no SSE stream (simple + works on serverless)
    });
    transport.onerror = (err) => log.warn(`[${rid}] transport error`, { error: err.message });

    try {
      await server.connect(transport);
      const res = await transport.handleRequest(forwarded, { parsedBody: body });
      log.debug(`[${rid}] <-- ${res.status} (${Date.now() - started} ms)`);
      return withCors(res);
    } finally {
      // JSON mode: the response is fully built by now, so it is safe to tear down.
      await transport.close().catch(() => {});
      await server.close().catch(() => {});
    }
  } catch (e) {
    log.error(`[${rid}] unexpected error`, { error: e instanceof Error ? e.message : String(e) });
    return withCors(jsonRpcError(500, -32603, "Internal server error."));
  }
}
