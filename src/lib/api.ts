// Small helpers so every REST route handles auth and errors the same way.
import { requireUser, SESSION_COOKIE, type User } from "@/lib/services/auth";
import { AppError } from "@/lib/services/errors";

export function errorResponse(e: unknown): Response {
  if (e instanceof AppError) return Response.json(e.toJSON(), { status: e.status });
  console.error(e);
  return Response.json({ error: { code: "INTERNAL", message: "Something went wrong." } }, { status: 500 });
}

/** Default size limit for a JSON body. Profiles, logins and cart edits are a few hundred bytes. */
export const MAX_JSON_BYTES = 64 * 1024;

/**
 * Reads a JSON body, refusing bodies over `maxBytes` (413) before parsing them, since some
 * routes (e.g. /api/eval/token) are open to anyone on the internet.
 */
export async function readJson(req: Request, maxBytes = MAX_JSON_BYTES): Promise<unknown> {
  const tooLarge = () =>
    new AppError("BODY_TOO_LARGE", `Request body is too large (max ${Math.round(maxBytes / 1024)} KB).`, 413);
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw tooLarge();
  let text: string;
  try {
    text = await req.text();
  } catch {
    throw new AppError("INVALID_JSON", "Request body must be valid JSON.");
  }
  if (Buffer.byteLength(text) > maxBytes) throw tooLarge();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new AppError("INVALID_JSON", "Request body must be valid JSON.");
  }
}

/** Runs `fn` for the logged-in user (Bearer token or session cookie) and returns JSON. */
export async function withUser(req: Request, fn: (user: User) => Promise<unknown>, status = 200): Promise<Response> {
  try {
    const user = await requireUser(req);
    return Response.json(await fn(user), { status });
  } catch (e) {
    return errorResponse(e);
  }
}

export function sessionCookie(token: string): string {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}${secure}`;
}

export const clearSessionCookie = () => `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
