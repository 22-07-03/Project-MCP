// Load restaurants and dishes from data/*.json into the database.
// Safe to re-run: existing rows are updated, ids never change.
// Run: npm run db:seed
import { config } from "dotenv";
config({ path: ".env.local" });

import { readFileSync } from "node:fs";
import { sql as dsql } from "drizzle-orm";

type RawRestaurant = {
  id: string; name: string; city: string; cuisine: string; description: string;
  lat: number; lng: number; rating: number; open_hours: string; is_open: boolean; price_band: number;
};
type RawDish = {
  id: string; restaurant_id: string; name: string; veg_type: string; jain_friendly: boolean;
  spice_level: number; allergens: string[]; price: number; prep_minutes: number; rating: number;
};

async function main() {
  const { db } = await import("../src/lib/db");
  const { restaurants, dishes } = await import("../src/lib/db/schema");

  const rawR: RawRestaurant[] = JSON.parse(readFileSync("data/restaurants.json", "utf8"));
  const rawD: RawDish[] = JSON.parse(readFileSync("data/dishes.json", "utf8"));

  await db
    .insert(restaurants)
    .values(
      rawR.map((r) => ({
        id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, description: r.description,
        lat: r.lat, lng: r.lng, rating: r.rating, openHours: r.open_hours, isOpen: r.is_open,
        priceBand: r.price_band,
      })),
    )
    .onConflictDoUpdate({
      target: restaurants.id,
      set: {
        name: dsql`excluded.name`, city: dsql`excluded.city`, cuisine: dsql`excluded.cuisine`,
        description: dsql`excluded.description`, lat: dsql`excluded.lat`, lng: dsql`excluded.lng`,
        rating: dsql`excluded.rating`, openHours: dsql`excluded.open_hours`,
        isOpen: dsql`excluded.is_open`, priceBand: dsql`excluded.price_band`,
      },
    });
  console.log(`restaurants: ${rawR.length}`);

  const CHUNK = 500;
  for (let i = 0; i < rawD.length; i += CHUNK) {
    const chunk = rawD.slice(i, i + CHUNK).map((d) => ({
      id: d.id, restaurantId: d.restaurant_id, name: d.name, vegType: d.veg_type,
      jainFriendly: d.jain_friendly, spiceLevel: d.spice_level, allergens: d.allergens,
      price: d.price, prepMinutes: d.prep_minutes, rating: d.rating,
    }));
    await db
      .insert(dishes)
      .values(chunk)
      .onConflictDoUpdate({
        target: dishes.id,
        set: {
          restaurantId: dsql`excluded.restaurant_id`, name: dsql`excluded.name`,
          vegType: dsql`excluded.veg_type`, jainFriendly: dsql`excluded.jain_friendly`,
          spiceLevel: dsql`excluded.spice_level`, allergens: dsql`excluded.allergens`,
          price: dsql`excluded.price`, prepMinutes: dsql`excluded.prep_minutes`,
          rating: dsql`excluded.rating`,
        },
      });
  }
  console.log(`dishes: ${rawD.length}`);
}

main().catch((e) => {
  console.error("Seed failed:", e);
  process.exit(1);
});
