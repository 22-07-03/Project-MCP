import { withUser } from "@/lib/api";
import { clearCart, viewCart } from "@/lib/services/cart";

export async function GET(req: Request) {
  return withUser(req, (user) => viewCart(user));
}

export async function DELETE(req: Request) {
  return withUser(req, (user) => clearCart(user));
}
