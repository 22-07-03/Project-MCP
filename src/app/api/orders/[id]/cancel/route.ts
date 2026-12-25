import { withUser } from "@/lib/api";
import { cancelOrder } from "@/lib/services/orders";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withUser(req, (user) => cancelOrder(user, id));
}
