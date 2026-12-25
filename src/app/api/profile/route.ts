import { errorResponse, readJson, withUser } from "@/lib/api";
import { publicProfile, updateProfile } from "@/lib/services/auth";

export async function GET(req: Request) {
  return withUser(req, async (user) => publicProfile(user));
}

// PUT {name?, city?, diet?, allergens?, budget?, address?, lat?, lng?}
export async function PUT(req: Request) {
  let body: unknown;
  try {
    body = await readJson(req);
  } catch (e) {
    return errorResponse(e);
  }
  return withUser(req, async (user) => publicProfile(await updateProfile(user, body)));
}
