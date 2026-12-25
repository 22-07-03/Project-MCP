import { withUser } from "@/lib/api";
import { previewOrder } from "@/lib/services/orders";

export async function POST(req: Request) {
  return withUser(req, (user) => previewOrder(user));
}
