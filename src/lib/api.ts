// Small helpers so every REST route handles auth and errors the same way.
import { requireUser, SESSION_COOKIE, type User } from "@/lib/services/auth";
import { AppError } from "@/lib/services/errors";

export function errorResponse(e: unknown): Response {
  if (e instanceof AppError) return Response.json(e.toJSON(), { status: e.status });
  console.error(e);
  return Response.json({ error: { code: "INTERNAL", message: "Something went wrong." } }, { status: 500 });
}

export async function readJson(req: Request): Promise<unknown> {
  try {
    const text = await req.text();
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
