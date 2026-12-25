import { errorResponse, readJson, sessionCookie } from "@/lib/api";
import { login, publicProfile } from "@/lib/services/auth";

export async function POST(req: Request) {
  try {
    const { user, token } = await login(await readJson(req));
    return Response.json({ user: publicProfile(user), token }, { headers: { "Set-Cookie": sessionCookie(token) } });
  } catch (e) {
    return errorResponse(e);
  }
}
