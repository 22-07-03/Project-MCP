import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { cartItems, carts } from "@/lib/db/schema";
import type { User } from "./auth";
import { getCatalog, type Dish, type Restaurant } from "./catalog";
import { AppError, notFound } from "./errors";
import { refuse } from "./guard";
import {
  deliveryEtaMinutes,
  dishBlockReasons,
  HIGH_VALUE_THRESHOLD,
  haversineKm,
  MAX_QUANTITY_PER_ITEM,
  normalizeAllergens,
  restaurantOrderable,
} from "./rules";

export type CartLine = { dish: Dish; quantity: number };
export type LoadedCart = { restaurant: Restaurant | null; lines: CartLine[] };

export async function loadCart(userId: string): Promise<LoadedCart> {
  const cat = await getCatalog();
  const [cartRows, itemRows] = await Promise.all([
    db.select().from(carts).where(eq(carts.userId, userId)).limit(1),
    db.select().from(cartItems).where(eq(cartItems.userId, userId)),
  ]);
  const lines = itemRows
    .map((i) => ({ dish: cat.dishes.get(i.dishId)!, quantity: i.quantity }))
    .filter((l) => l.dish)
    .sort((a, b) => a.dish.id.localeCompare(b.dish.id));
  const rid = cartRows[0]?.restaurantId;
  return { restaurant: lines.length && rid ? (cat.restaurants.get(rid) ?? null) : null, lines };
}

/** Fingerprint of the exact cart contents. Any change (item, quantity, restaurant) changes it. */
export function cartHash(cart: LoadedCart): string {
  const body = `${cart.restaurant?.id ?? ""}|${cart.lines.map((l) => `${l.dish.id}x${l.quantity}`).join(",")}`;
  return createHash("sha256").update(body).digest("hex");
}

/** Re-checks every safety rule for every line. Used by view, preview and place. */
export function cartProblems(user: User, cart: LoadedCart): string[] {
  const problems: string[] = [];
  if (cart.restaurant) {
    const o = restaurantOrderable(cart.restaurant);
    if (!o.ok) problems.push(`${cart.restaurant.name}: ${o.reason}`);
    if (cart.restaurant.city !== user.city)
      problems.push(`${cart.restaurant.name} is in ${cart.restaurant.city}; it does not deliver to ${user.city}`);
  }
  for (const l of cart.lines) {
    for (const r of dishBlockReasons(user, l.dish)) problems.push(`${l.dish.name} (${l.dish.id}) ${r}`);
  }
  return problems;
}

export function cartSummary(user: User, cart: LoadedCart) {
  const r = cart.restaurant;
  const distanceKm = r ? haversineKm(user, r) : 0;
  const items = cart.lines.map((l) => ({
    dish_id: l.dish.id,
    name: l.dish.name,
    quantity: l.quantity,
    unit_price: l.dish.price,
    line_total: l.dish.price * l.quantity,
    spice_level: l.dish.spiceLevel,
    veg_type: l.dish.vegType,
    allergens: l.dish.allergens,
  }));
  const total = items.reduce((s, i) => s + i.line_total, 0);
  const problems = cartProblems(user, cart);
  return {
    restaurant: r ? { id: r.id, name: r.name, cuisine: r.cuisine, city: r.city } : null,
    items,
    item_count: items.reduce((s, i) => s + i.quantity, 0),
    total,
    eta_minutes: r && cart.lines.length ? deliveryEtaMinutes(Math.max(...cart.lines.map((l) => l.dish.prepMinutes)), distanceKm) : null,
    budget: user.budget,
    over_budget: total > user.budget,
    high_value: total > HIGH_VALUE_THRESHOLD,
    problems,
  };
}

export async function viewCart(user: User) {
  return cartSummary(user, await loadCart(user.id));
}

// ---------- add_to_cart ----------

export const addToCartSchema = z.object({
  dish_id: z.string().trim().min(1).describe("Dish id, e.g. D0001"),
  quantity: z.number().int().min(1).max(MAX_QUANTITY_PER_ITEM).default(1).describe("How many to add (default 1)"),
  replace_cart: z
    .boolean()
    .default(false)
    .describe("Set true to empty a cart from another restaurant first. Only do this if the user agreed."),
  avoid_allergens: z
    .array(z.string())
    .max(10)
    .optional()
    .describe("Allergens the user mentioned in this conversation (on top of their profile), e.g. ['dairy']"),
});

export async function addToCart(user: User, rawInput: unknown) {
  const p = addToCartSchema.safeParse(rawInput);
  if (!p.success) throw new AppError("INVALID_INPUT", p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  const { quantity, replace_cart } = p.data;
  const dishId = p.data.dish_id.toUpperCase();

  const cat = await getCatalog();
  const dish = cat.dishes.get(dishId);
  if (!dish) throw notFound("Dish", dishId);
  const restaurant = cat.restaurants.get(dish.restaurantId)!;

  // Guardrails: enforced here in code, whatever the model or the user's message says.
  // Allergens said in chat ("no dairy") count too, on top of the profile.
  const extra = normalizeAllergens(p.data.avoid_allergens);
  const checkUser = extra.length ? { ...user, allergens: [...new Set([...user.allergens, ...extra])] } : user;
  const blocked = dishBlockReasons(checkUser, dish);
  if (blocked.length) {
    const allergen = blocked.some((b) => b.includes("allergen"));
    throw refuse(
      allergen ? "R1" : "R2",
      allergen ? "ALLERGEN_BLOCKED" : "DIET_BLOCKED",
      `Not added: ${dish.name} (${dish.id}) ${blocked.join(" and ")}. Suggest a different dish.`,
      422,
      { user_id: user.id, dish_id: dish.id, reasons: blocked },
    );
  }
  const orderable = restaurantOrderable(restaurant);
  if (!orderable.ok)
    throw refuse("R3", orderable.code, `Not added: ${restaurant.name} (${restaurant.id}) ${orderable.reason}.`, 422, {
      user_id: user.id,
      restaurant_id: restaurant.id,
      open_hours: restaurant.openHours,
    });
  if (restaurant.city !== user.city)
    throw refuse(
      "R4",
      "OUT_OF_DELIVERY_AREA",
      `Not added: ${restaurant.name} is in ${restaurant.city} and does not deliver to ${user.city}.`,
      422,
      { user_id: user.id, restaurant_id: restaurant.id, restaurant_city: restaurant.city, user_city: user.city },
    );

  const cart = await loadCart(user.id);
  if (cart.restaurant && cart.restaurant.id !== restaurant.id) {
    if (!replace_cart) {
      throw new AppError(
        "CART_HAS_OTHER_RESTAURANT",
        `Your cart has items from ${cart.restaurant.name}. A cart can only hold one restaurant. Ask the user whether to replace it, then call again with replace_cart=true.`,
        409,
        { current_restaurant_id: cart.restaurant.id },
      );
    }
    await db.delete(cartItems).where(eq(cartItems.userId, user.id));
    cart.lines = [];
  }

  const existing = cart.lines.find((l) => l.dish.id === dish.id)?.quantity ?? 0;
  const newQty = existing + quantity;
  if (newQty > MAX_QUANTITY_PER_ITEM)
    throw new AppError("QUANTITY_LIMIT", `At most ${MAX_QUANTITY_PER_ITEM} of one dish per order (you would have ${newQty}).`);

  await db.batch([
    db
      .insert(carts)
      .values({ userId: user.id, restaurantId: restaurant.id })
      .onConflictDoUpdate({ target: carts.userId, set: { restaurantId: restaurant.id, updatedAt: new Date() } }),
    db
      .insert(cartItems)
      .values({ userId: user.id, dishId: dish.id, quantity: newQty })
      .onConflictDoUpdate({ target: [cartItems.userId, cartItems.dishId], set: { quantity: newQty } }),
  ]);

  return { added: { dish_id: dish.id, name: dish.name, quantity }, cart: await viewCart(user) };
}

// ---------- update quantity / remove / clear ----------

export const updateCartItemSchema = z.object({
  dish_id: z.string().trim().min(1).describe("Dish id already in the cart"),
  quantity: z.number().int().min(0).max(MAX_QUANTITY_PER_ITEM).describe("New quantity; 0 removes the dish"),
});

export async function updateCartItem(user: User, rawInput: unknown) {
  const p = updateCartItemSchema.safeParse(rawInput);
  if (!p.success) throw new AppError("INVALID_INPUT", p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  const dishId = p.data.dish_id.toUpperCase();
  const cart = await loadCart(user.id);
  if (!cart.lines.some((l) => l.dish.id === dishId)) throw new AppError("NOT_IN_CART", `${dishId} is not in your cart.`, 404);
  if (p.data.quantity === 0) {
    await db.delete(cartItems).where(and(eq(cartItems.userId, user.id), eq(cartItems.dishId, dishId)));
  } else {
    await db
      .update(cartItems)
      .set({ quantity: p.data.quantity })
      .where(and(eq(cartItems.userId, user.id), eq(cartItems.dishId, dishId)));
  }
  await db.update(carts).set({ updatedAt: new Date() }).where(eq(carts.userId, user.id));
  return viewCart(user);
}

export async function clearCart(user: User) {
  await db.delete(cartItems).where(eq(cartItems.userId, user.id));
  await db.update(carts).set({ restaurantId: null, updatedAt: new Date() }).where(eq(carts.userId, user.id));
  return viewCart(user);
}
