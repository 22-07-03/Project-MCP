import { withUser } from "@/lib/api";
import { searchRestaurants } from "@/lib/services/catalog";

const NUMBER_FIELDS = ["max_price", "min_rating", "max_eta_minutes", "min_spice", "max_spice", "limit"];

// GET /api/restaurants?query=biryani&max_price=300&avoid_allergens=soy,peanut
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const input: Record<string, unknown> = {};
  for (const [k, v] of params) {
    if (NUMBER_FIELDS.includes(k)) input[k] = Number(v);
    else if (k === "avoid_allergens") input[k] = v.split(",").filter(Boolean);
    else if (k === "include_closed") input[k] = v === "true";
    else input[k] = v;
  }
  return withUser(req, (user) => searchRestaurants(user, input));
}
