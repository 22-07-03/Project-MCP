import { withUser } from "@/lib/api";
import { getMenu } from "@/lib/services/catalog";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withUser(req, (user) => getMenu(user, id));
}
