import { errorResponse, readJson, sessionCookie } from "@/lib/api";
import { publicProfile, signup } from "@/lib/services/auth";

export async function POST(req: Request) {
  try {
    const { user, token } = await signup(await readJson(req));
    return Response.json({ user: publicProfile(user), token }, { status: 201, headers: { "Set-Cookie": sessionCookie(token) } });
  } catch (e) {
    return errorResponse(e);
  }
}
