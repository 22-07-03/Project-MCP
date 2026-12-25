import { clearSessionCookie } from "@/lib/api";
import { revokeToken, tokenFromRequest } from "@/lib/services/auth";

export async function POST(req: Request) {
  const token = tokenFromRequest(req);
  if (token) await revokeToken(token).catch(() => {});
  return Response.json({ ok: true }, { headers: { "Set-Cookie": clearSessionCookie() } });
}
