// Required contract: POST {"diet","allergens","city","budget"} -> {"token"} usable as the MCP bearer token.
import { errorResponse, readJson } from "@/lib/api";
import { createEvalUser } from "@/lib/services/auth";

export async function POST(req: Request) {
  try {
    const { user, token } = await createEvalUser(await readJson(req));
    return Response.json({ token, user_id: user.id });
  } catch (e) {
    return errorResponse(e);
  }
}
