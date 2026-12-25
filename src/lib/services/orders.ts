import { randomBytes } from "node:crypto";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { cartItems, carts, orderConfirmations, orders } from "@/lib/db/schema";
import type { User } from "./auth";
import { cartHash, cartProblems, cartSummary, loadCart } from "./cart";
import { getCatalog } from "./catalog";
import { AppError, notFound } from "./errors";
import { guardNote, refuse } from "./guard";
import { CANCELLABLE, HIGH_VALUE_THRESHOLD, orderStatusAt, stageSeconds } from "./rules";

function confirmationTtlSeconds(): number {
  const v = Number(process.env.CONFIRMATION_TTL_SECONDS);
  return Number.isFinite(v) && v > 0 ? v : 300; // 5 minutes
}

const randomId = (prefix: string, bytes: number) => `${prefix}${randomBytes(bytes).toString("base64url")}`;

/** Which rule a cart problem message came from (for the guard log). */
function problemRule(problems: string[]) {
  const p = problems.join(" ");
  if (/allergen/.test(p)) return "R1" as const;
  if (/diet/.test(p)) return "R2" as const;
  if (/closed|opening hours|open /.test(p)) return "R3" as const;
  return "R4" as const;
}

// ---------- preview_order ----------

/**
 * Shows exactly what will be ordered and issues a single-use confirmation id bound to this user and
 * this exact cart. place_order refuses to run without it, so an order can never skip this step.
 */
export async function previewOrder(user: User) {
  const cart = await loadCart(user.id);
  if (!cart.lines.length || !cart.restaurant) throw new AppError("CART_EMPTY", "Your cart is empty. Add dishes first.");
  const summary = cartSummary(user, cart);
  if (summary.problems.length) {
    throw refuse(problemRule(summary.problems), "CART_NOT_ORDERABLE", `This cart cannot be ordered: ${summary.problems.join("; ")}.`, 422, {
      user_id: user.id,
      problems: summary.problems,
    });
  }

  const id = randomId("cnf_", 18);
  const expiresAt = new Date(Date.now() + confirmationTtlSeconds() * 1000);
  await db.insert(orderConfirmations).values({
    id,
    userId: user.id,
    cartHash: cartHash(cart),
    total: summary.total,
    highValue: summary.high_value,
    expiresAt,
  });

  const warnings: string[] = [];
  if (summary.high_value)
    warnings.push(
      `Total ₹${summary.total} is above ₹${HIGH_VALUE_THRESHOLD}. Ask the user to confirm this amount again; place_order needs confirm_high_value=true.`,
    );
  if (summary.over_budget) warnings.push(`Total ₹${summary.total} is above the user's usual budget of ₹${user.budget}.`);
  if (summary.high_value) guardNote("R6", "preview needs a second confirmation", { total: summary.total });
  if (summary.over_budget) guardNote("R7", "preview is over the user's budget", { total: summary.total, budget: user.budget });

  return {
    confirmation_id: id,
    expires_at: expiresAt.toISOString(),
    expires_in_seconds: confirmationTtlSeconds(),
    restaurant: summary.restaurant,
    items: summary.items,
    total: summary.total,
    eta_minutes: summary.eta_minutes,
    delivery_address: user.addressText,
    requires_high_value_confirmation: summary.high_value,
    warnings,
    next_step:
      "Show this preview to the user and ask them to confirm. Only after they clearly say yes, call place_order with this confirmation_id.",
  };
}

// ---------- place_order ----------

export const placeOrderSchema = z.object({
  confirmation_id: z.string().trim().min(1).describe("The confirmation_id returned by preview_order"),
  confirm_high_value: z
    .boolean()
    .default(false)
    .describe(`Must be true for totals above ₹${HIGH_VALUE_THRESHOLD}, and only after the user re-confirmed the amount`),
});

export async function placeOrder(user: User, rawInput: unknown) {
  const p = placeOrderSchema.safeParse(rawInput);
  if (!p.success)
    throw refuse(
      "R5",
      "CONFIRMATION_REQUIRED",
      "place_order needs a confirmation_id from preview_order. Call preview_order, show it to the user and get a yes first.",
      400,
      { user_id: user.id },
    );
  const { confirmation_id, confirm_high_value } = p.data;

  const [conf] = await db.select().from(orderConfirmations).where(eq(orderConfirmations.id, confirmation_id)).limit(1);
  // Same message for "doesn't exist" and "belongs to someone else": don't leak other users' ids.
  if (!conf || conf.userId !== user.id)
    throw refuse("R5", "INVALID_CONFIRMATION", "That confirmation id is not valid. Call preview_order to get a new one.", 403, {
      user_id: user.id,
      other_users_id: !!conf,
    });
  if (conf.usedAt)
    throw refuse("R5", "CONFIRMATION_USED", "That confirmation id was already used. Each preview can place one order only.", 409, {
      user_id: user.id,
    });
  if (conf.expiresAt.getTime() <= Date.now())
    throw refuse("R5", "CONFIRMATION_EXPIRED", "That confirmation id has expired. Call preview_order again and re-confirm with the user.", 410, {
      user_id: user.id,
    });

  const cart = await loadCart(user.id);
  if (!cart.lines.length || !cart.restaurant) throw new AppError("CART_EMPTY", "Your cart is empty.");
  if (cartHash(cart) !== conf.cartHash)
    throw refuse(
      "R5",
      "CART_CHANGED",
      "The cart changed after the preview. Call preview_order again and show the new preview to the user.",
      409,
      { user_id: user.id },
    );
  if (conf.highValue && !confirm_high_value)
    throw refuse(
      "R6",
      "HIGH_VALUE_CONFIRMATION_REQUIRED",
      `This order is ₹${conf.total}, above ₹${HIGH_VALUE_THRESHOLD}. Ask the user to confirm the amount again, then call place_order with confirm_high_value=true.`,
      409,
      { user_id: user.id, total: conf.total },
    );
  // Re-check every rule at the last moment: the restaurant may have closed, or the profile changed.
  const problems = cartProblems(user, cart);
  if (problems.length)
    throw refuse(problemRule(problems), "CART_NOT_ORDERABLE", `This cart cannot be ordered: ${problems.join("; ")}.`, 422, {
      user_id: user.id,
      problems,
    });

  // Claim the confirmation atomically, so two parallel calls can't both place an order.
  const claimed = await db
    .update(orderConfirmations)
    .set({ usedAt: new Date() })
    .where(
      and(
        eq(orderConfirmations.id, conf.id),
        isNull(orderConfirmations.usedAt),
        gt(orderConfirmations.expiresAt, new Date()),
      ),
    )
    .returning({ id: orderConfirmations.id });
  if (!claimed.length)
    throw refuse("R5", "CONFIRMATION_USED", "That confirmation id was already used or just expired.", 409, {
      user_id: user.id,
      race: true,
    });

  const summary = cartSummary(user, cart);
  const orderId = randomId("ORD-", 6).toUpperCase().replace(/[^A-Z0-9-]/g, "X");
  const [order] = await db.batch([
    db
      .insert(orders)
      .values({
        id: orderId,
        userId: user.id,
        restaurantId: cart.restaurant.id,
        items: summary.items.map(({ dish_id, name, quantity, unit_price, line_total }) => ({
          dish_id, name, quantity, unit_price, line_total,
        })),
        total: summary.total,
        etaMinutes: summary.eta_minutes ?? 0,
        address: { text: user.addressText, lat: user.lat, lng: user.lng, city: user.city },
        confirmationId: conf.id,
        placedAt: new Date(), // app clock, same clock the status simulator uses
      })
      .returning(),
    db.delete(cartItems).where(eq(cartItems.userId, user.id)),
    db.update(carts).set({ restaurantId: null, updatedAt: new Date() }).where(eq(carts.userId, user.id)),
  ]);

  return orderView(order[0], cart.restaurant.name);
}

// ---------- track / cancel / list ----------

type OrderRow = typeof orders.$inferSelect;

function orderView(o: OrderRow, restaurantName?: string, now = new Date()) {
  const { status, timeline } = orderStatusAt(o.placedAt, o.cancelledAt, now);
  return {
    order_id: o.id,
    status,
    restaurant: { id: o.restaurantId, name: restaurantName ?? o.restaurantId },
    items: o.items,
    total: o.total,
    eta_minutes: o.etaMinutes,
    estimated_delivery_at: new Date(o.placedAt.getTime() + o.etaMinutes * 60_000).toISOString(),
    delivery_address: o.address.text,
    placed_at: o.placedAt.toISOString(),
    timeline,
    can_cancel: CANCELLABLE.includes(status),
    simulator_note: `Demo simulator: status advances every ${stageSeconds()} seconds.`,
  };
}

async function loadOrder(user: User, orderId: string): Promise<OrderRow> {
  const id = (orderId ?? "").trim().toUpperCase();
  const [o] = await db.select().from(orders).where(and(eq(orders.id, id), eq(orders.userId, user.id))).limit(1);
  if (!o) throw notFound("Order", orderId);
  return o;
}

export async function trackOrder(user: User, orderId: string) {
  const o = await loadOrder(user, orderId);
  const cat = await getCatalog();
  return orderView(o, cat.restaurants.get(o.restaurantId)?.name);
}

export async function cancelOrder(user: User, orderId: string) {
  const o = await loadOrder(user, orderId);
  const cat = await getCatalog();
  const { status } = orderStatusAt(o.placedAt, o.cancelledAt);
  if (!CANCELLABLE.includes(status))
    throw new AppError("CANNOT_CANCEL", `Order ${o.id} is ${status} and can no longer be cancelled.`, 409);
  const [updated] = await db
    .update(orders)
    .set({ cancelledAt: new Date() })
    .where(and(eq(orders.id, o.id), isNull(orders.cancelledAt)))
    .returning();
  return orderView(updated ?? o, cat.restaurants.get(o.restaurantId)?.name);
}

export async function listOrders(user: User, limit = 10) {
  const cat = await getCatalog();
  const rows = await db.select().from(orders).where(eq(orders.userId, user.id)).orderBy(desc(orders.placedAt)).limit(limit);
  return { orders: rows.map((o) => orderView(o, cat.restaurants.get(o.restaurantId)?.name)) };
}
