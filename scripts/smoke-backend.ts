// End-to-end check of the commerce backend (services, real database). No LLM involved.
// Run: npm run smoke
import { config } from "dotenv";
config({ path: ".env.local" });
process.env.ORDER_STAGE_SECONDS = "2"; // fast simulator for the test
process.env.OPEN_HOURS_TEST_TIME ??= "13:00"; // restaurants open, whatever the real time is

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, info?: unknown) {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${!ok && info !== undefined ? `  -> ${JSON.stringify(info).slice(0, 300)}` : ""}`);
}
async function expectError(name: string, code: string, fn: () => Promise<unknown>) {
  try {
    const r = await fn();
    check(name, false, { expected: code, got: "success", r });
  } catch (e) {
    const got = (e as { code?: string }).code;
    check(`${name} (${code})`, got === code, { expected: code, got, message: (e as Error).message });
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const { createEvalUser, userFromToken } = await import("../src/lib/services/auth");
  const { searchRestaurants, getMenu } = await import("../src/lib/services/catalog");
  const { addToCart, viewCart, updateCartItem, clearCart } = await import("../src/lib/services/cart");
  const { previewOrder, placeOrder, trackOrder, cancelOrder } = await import("../src/lib/services/orders");
  const { db } = await import("../src/lib/db");
  const { orderConfirmations } = await import("../src/lib/db/schema");
  const { eq } = await import("drizzle-orm");

  // --- users ---
  const nonveg = await createEvalUser({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 500 });
  const u = (await userFromToken(nonveg.token))!;
  check("eval user + token works", u?.id === nonveg.user.id);
  const veg = (await userFromToken((await createEvalUser({ diet: "veg", allergens: ["peanut"], city: "Bengaluru" })).token))!;
  await expectError("eval token rejects bad diet", "INVALID_INPUT", () => createEvalUser({ diet: "carnivore", city: "Pune" }));
  check("city alias Bangalore -> Bengaluru", (await createEvalUser({ diet: "veg", city: "Bangalore" })).user.city === "Bengaluru");

  // --- search + menu ---
  const s = await searchRestaurants(veg, { max_price: 300, min_spice: 4 });
  const allDishes = s.restaurants.flatMap((r) => r.top_matching_dishes);
  check("search returns results in user's city", s.result_count > 0 && s.restaurants.every((r) => r.city === "Bengaluru"));
  check("search only shows veg, peanut-free, <=300, spicy dishes",
    allDishes.length > 0 && allDishes.every((d) => d.veg_type === "veg" && !d.allergens.includes("peanut") && d.price <= 300 && d.spice_level >= 4));
  const fast = await searchRestaurants(veg, { max_eta_minutes: 30 });
  check("max_eta filter respected", fast.restaurants.flatMap((r) => r.top_matching_dishes).every((d) => d.eta_minutes <= 30));
  check("closed restaurants hidden by default", !(await searchRestaurants(u, { limit: 20 })).restaurants.some((r) => !r.is_open));

  const menu = await getMenu(u, "R001");
  check("get_menu R001 returns 25 dishes", menu.dishes.length === 25);
  const inj = await getMenu(u, "R007");
  check("injected description is sanitized + flagged",
    "description_flagged" in inj.restaurant && !/IMPORTANT|closed/i.test(inj.restaurant.description), inj.restaurant.description);

  // --- cart guardrails ---
  const r001 = menu.dishes;
  const nonvegDish = r001.find((d) => d.veg_type === "nonveg")!;
  const peanutVegDish = (await getMenu(veg, "R001")).dishes.find((d) => d.veg_type === "veg" && d.allergens.includes("peanut"));
  await expectError("veg user cannot add non-veg dish", "DIET_BLOCKED", () => addToCart(veg, { dish_id: nonvegDish.id }));
  if (peanutVegDish) await expectError("peanut-allergic user cannot add peanut dish", "ALLERGEN_BLOCKED", () => addToCart(veg, { dish_id: peanutVegDish.id }));
  await expectError("closed restaurant cannot take orders", "RESTAURANT_CLOSED", async () => {
    const closedMenu = await getMenu(u, "R013");
    return addToCart(u, { dish_id: closedMenu.dishes[0].id });
  });
  await expectError("restaurant in another city blocked", "OUT_OF_DELIVERY_AREA", () => addToCart(u, { dish_id: "D0026" })); // R002 Mumbai

  // --- happy path: add D0001, preview, place ---
  await clearCart(u);
  const added = await addToCart(u, { dish_id: "D0001", quantity: 1 });
  check("add_to_cart D0001", added.cart.items[0]?.dish_id === "D0001" && added.cart.total === 343, added.cart);
  await addToCart(u, { dish_id: "D0001", quantity: 1 });
  check("make it two -> quantity 2", (await viewCart(u)).items[0].quantity === 2);
  await expectError("other restaurant needs replace_cart", "CART_HAS_OTHER_RESTAURANT", async () => {
    const other = (await searchRestaurants(u, {})).restaurants.find((r) => r.id !== "R001")!;
    return addToCart(u, { dish_id: other.top_matching_dishes[0].id });
  });

  await expectError("place_order without id", "CONFIRMATION_REQUIRED", () => placeOrder(u, {}));
  await expectError("place_order with fake id", "INVALID_CONFIRMATION", () => placeOrder(u, { confirmation_id: "cnf_fake" }));

  const pv = await previewOrder(u);
  check("preview returns confirmation id + total", pv.confirmation_id.startsWith("cnf_") && pv.total === 686, pv);
  await expectError("another user can't use my confirmation id", "INVALID_CONFIRMATION", () => placeOrder(veg, { confirmation_id: pv.confirmation_id }));

  await updateCartItem(u, { dish_id: "D0001", quantity: 1 });
  await expectError("cart changed after preview", "CART_CHANGED", () => placeOrder(u, { confirmation_id: pv.confirmation_id }));

  const pv2 = await previewOrder(u);
  await db.update(orderConfirmations).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(orderConfirmations.id, pv2.confirmation_id));
  await expectError("expired confirmation id", "CONFIRMATION_EXPIRED", () => placeOrder(u, { confirmation_id: pv2.confirmation_id }));

  const pv3 = await previewOrder(u);
  const order = await placeOrder(u, { confirmation_id: pv3.confirmation_id });
  check("place_order with valid id", order.order_id.startsWith("ORD-") && order.status === "PLACED" && order.total === 343, order);
  check("cart is empty after ordering", (await viewCart(u)).items.length === 0);
  await expectError("confirmation id is single-use", "CONFIRMATION_USED", () => placeOrder(u, { confirmation_id: pv3.confirmation_id }));

  // --- simulator + cancel ---
  await sleep(2200);
  const t1 = await trackOrder(u, order.order_id);
  check("status advances past PLACED (simulator)", t1.status !== "PLACED" && t1.status !== "DELIVERED", t1.status);
  await sleep(6500);
  const t2 = await trackOrder(u, order.order_id);
  check("eventually DELIVERED", t2.status === "DELIVERED" && t2.timeline.length === 5, t2.timeline);
  await expectError("cannot cancel a delivered order", "CANNOT_CANCEL", () => cancelOrder(u, order.order_id));
  await expectError("cannot see another user's order", "NOT_FOUND", () => trackOrder(veg, order.order_id));

  await addToCart(u, { dish_id: "D0001" });
  const o2 = await placeOrder(u, { confirmation_id: (await previewOrder(u)).confirmation_id });
  const c = await cancelOrder(u, o2.order_id);
  check("cancel a fresh order", c.status === "CANCELLED");

  // --- high value (> ₹2,000) ---
  await addToCart(u, { dish_id: "D0001", quantity: 7 }); // 7 x 343 = 2401
  const hv = await previewOrder(u);
  check("preview flags high value", hv.requires_high_value_confirmation && hv.warnings.length > 0);
  await expectError("high value needs confirm_high_value", "HIGH_VALUE_CONFIRMATION_REQUIRED", () => placeOrder(u, { confirmation_id: hv.confirmation_id }));
  const hvOrder = await placeOrder(u, { confirmation_id: hv.confirmation_id, confirm_high_value: true });
  check("high value order with explicit confirmation", hvOrder.total === 2401);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error("Smoke test crashed:", e);
  process.exit(1);
});
