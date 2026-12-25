import { readJson, withUser } from "@/lib/api";
import { listOrders, placeOrder } from "@/lib/services/orders";

export async function GET(req: Request) {
  return withUser(req, (user) => listOrders(user));
}

// POST {confirmation_id, confirm_high_value?}
export async function POST(req: Request) {
  return withUser(req, async (user) => placeOrder(user, await readJson(req)), 201);
}
