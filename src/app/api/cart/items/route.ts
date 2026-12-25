import { readJson, withUser } from "@/lib/api";
import { addToCart, updateCartItem } from "@/lib/services/cart";

// POST {dish_id, quantity?, replace_cart?} adds; PATCH {dish_id, quantity} sets (0 removes).
export async function POST(req: Request) {
  return withUser(req, async (user) => addToCart(user, await readJson(req)));
}

export async function PATCH(req: Request) {
  return withUser(req, async (user) => updateCartItem(user, await readJson(req)));
}
