// Phase 2, Step 2: who is calling /mcp?
//
// Rules:
//   - The caller MUST send "Authorization: Bearer <token>".
//     The token comes from /api/eval/token (judges, tests) or from login.
//   - Cookies are NOT accepted on /mcp. /mcp allows cross-origin calls (CORS *)
//     so tools like MCP Inspector can connect; accepting the browser cookie there
//     would let any website act as a logged-in user.
//   - No token / bad format / unknown token -> 401 with a JSON-RPC style error
//     and a WWW-Authenticate header (what MCP clients expect).
//   - On success we return the user; every tool then works ONLY on that
//     user's cart and orders (the services take `user` as an argument).
import { createLogger, maskToken } from "@/lib/debug";
import { type User, userFromToken } from "@/lib/services/auth";

const log = createLogger("mcp:auth");

export type McpAuthResult =
  | { ok: true; user: User; token: string }
  | { ok: false; reason: "MISSING_TOKEN" | "BAD_FORMAT" | "INVALID_TOKEN"; message: string };

/** Pulls the token out of "Authorization: Bearer <token>". Bearer header only. */
export function bearerToken(req: Request): { token: string | null; problem?: "MISSING_TOKEN" | "BAD_FORMAT" } {
  const header = req.headers.get("authorization");
  if (!header) return { token: null, problem: "MISSING_TOKEN" };
  const m = header.match(/^Bearer\s+(\S+)\s*$/i);
  if (!m) return { token: null, problem: "BAD_FORMAT" };
  return { token: m[1] };
}

export async function authenticateMcpRequest(req: Request, rid: string): Promise<McpAuthResult> {
  const { token, problem } = bearerToken(req);
  log.debug(`[${rid}] checking Authorization header`, {
    present: req.headers.has("authorization"),
    token: maskToken(token),
  });

  if (problem === "MISSING_TOKEN") {
    log.warn(`[${rid}] rejected: no Authorization header`);
    return {
      ok: false,
      reason: "MISSING_TOKEN",
      message: "Missing token. Send 'Authorization: Bearer <token>'. Get a token from POST /api/eval/token.",
    };
  }
  if (problem === "BAD_FORMAT" || !token) {
    log.warn(`[${rid}] rejected: Authorization header is not 'Bearer <token>'`);
    return { ok: false, reason: "BAD_FORMAT", message: "Authorization header must be 'Bearer <token>'." };
  }

  const started = Date.now();
  const user = await userFromToken(token);
  log.debug(`[${rid}] token lookup took ${Date.now() - started} ms`, { found: Boolean(user) });

  if (!user) {
    log.warn(`[${rid}] rejected: unknown or revoked token`, { token: maskToken(token) });
    return { ok: false, reason: "INVALID_TOKEN", message: "Invalid or expired token. Get a new one from POST /api/eval/token." };
  }

  log.info(`[${rid}] authenticated`, {
    user_id: user.id,
    city: user.city,
    diet: user.diet,
    allergens: user.allergens,
    budget: user.budget,
  });
  return { ok: true, user, token };
}

/** 401 response in the shape MCP clients understand (JSON-RPC error + WWW-Authenticate). */
export function unauthorizedResponse(result: Extract<McpAuthResult, { ok: false }>, headers: HeadersInit = {}): Response {
  return Response.json(
    {
      jsonrpc: "2.0",
      error: { code: -32001, message: `${result.reason}: ${result.message}` },
      id: null,
    },
    {
      status: 401,
      headers: {
        ...Object.fromEntries(new Headers(headers)),
        "WWW-Authenticate": `Bearer realm="twiggy", error="invalid_token", error_description="${result.reason}"`,
      },
    },
  );
}
