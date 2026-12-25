import { withUser } from "@/lib/api";
import { trackOrder } from "@/lib/services/orders";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withUser(req, (user) => trackOrder(user, id));
}
