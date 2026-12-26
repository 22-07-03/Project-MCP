import { createHash, randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { apiTokens, users } from "@/lib/db/schema";
import { AppError } from "./errors";
import { CITY_CENTERS, type Diet, normalizeAllergens, normalizeCity, normalizeDiet } from "./rules";

export type User = typeof users.$inferSelect & { diet: Diet };

export { SESSION_COOKIE } from "@/lib/session-cookie";
import { SESSION_COOKIE } from "@/lib/session-cookie";

const hashToken = (raw: string) => createHash("sha256").update(raw).digest("hex");

export async function issueToken(userId: string, label = "session"): Promise<string> {
  const raw = `twg_${randomBytes(24).toString("base64url")}`;
  await db.insert(apiTokens).values({ tokenHash: hashToken(raw), userId, label });
  return raw;
}

export async function revokeToken(raw: string): Promise<void> {
  await db.delete(apiTokens).where(eq(apiTokens.tokenHash, hashToken(raw)));
}

export async function userFromToken(raw: string | null | undefined): Promise<User | null> {
  if (!raw) return null;
  const rows = await db
    .select({ user: users })
    .from(apiTokens)
    .innerJoin(users, eq(apiTokens.userId, users.id))
    .where(eq(apiTokens.tokenHash, hashToken(raw)))
    .limit(1);
  return (rows[0]?.user as User) ?? null;
}

/** Reads `Authorization: Bearer <token>` (MCP, API clients) or the session cookie (web app). */
export function tokenFromRequest(req: Request): string | null {
  const auth = req.headers.get("authorization");
  if (auth?.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim() || null;
  const cookie = req.headers.get("cookie") ?? "";
  const m = cookie.match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : null;
}

export async function requireUser(req: Request): Promise<User> {
  const user = await userFromToken(tokenFromRequest(req));
  if (!user) throw new AppError("UNAUTHORIZED", "Missing or invalid token. Log in or get a token first.", 401);
  return user;
}

// ---------- Profile input (shared by sign-up, profile update and eval token) ----------

const dietSchema = z
  .string()
  .transform((v, ctx) => {
    const d = normalizeDiet(v);
    if (!d) ctx.addIssue({ code: "custom", message: "diet must be one of veg, jain, eggetarian, nonveg" });
    return d as Diet;
  });

const citySchema = z.string().transform((v, ctx) => {
  const c = normalizeCity(v);
  if (!c) ctx.addIssue({ code: "custom", message: `city must be one of ${Object.keys(CITY_CENTERS).join(", ")}` });
  return c as string;
});

export const profileSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  city: citySchema,
  diet: dietSchema,
  allergens: z.array(z.string().max(40)).max(20).default([]).transform(normalizeAllergens),
  budget: z.coerce.number().int().min(50).max(100_000).default(500),
  address: z.string().trim().max(300).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});
export type ProfileInput = z.input<typeof profileSchema>;

function profileToRow(p: z.output<typeof profileSchema>) {
  const center = CITY_CENTERS[p.city];
  return {
    name: p.name ?? "Twiggy user",
    city: p.city,
    diet: p.diet,
    allergens: p.allergens,
    budget: p.budget,
    addressText: p.address ?? `${p.city} city centre`,
    lat: p.lat ?? center.lat,
    lng: p.lng ?? center.lng,
  };
}

function parseOrThrow<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const r = schema.safeParse(input);
  if (!r.success) {
    const msg = r.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");
    throw new AppError("INVALID_INPUT", msg, 400);
  }
  return r.data;
}

// ---------- Sign up / log in / eval users ----------

const signupSchema = profileSchema.extend({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(8, "password must be at least 8 characters").max(200),
});

export async function signup(input: unknown): Promise<{ user: User; token: string }> {
  const p = parseOrThrow(signupSchema, input);
  const existing = await db.select({ id: users.id }).from(users).where(eq(users.email, p.email)).limit(1);
  if (existing.length) throw new AppError("EMAIL_TAKEN", "An account with this email already exists. Log in instead.", 409);
  const [user] = await db
    .insert(users)
    .values({ id: randomUUID(), email: p.email, passwordHash: await bcrypt.hash(p.password, 10), ...profileToRow(p) })
    .returning();
  return { user: user as User, token: await issueToken(user.id, "web") };
}

export async function login(input: unknown): Promise<{ user: User; token: string }> {
  const p = parseOrThrow(z.object({ email: z.string().trim().toLowerCase(), password: z.string() }), input);
  const [user] = await db.select().from(users).where(eq(users.email, p.email)).limit(1);
  const ok = user?.passwordHash ? await bcrypt.compare(p.password, user.passwordHash) : false;
  if (!user || !ok) throw new AppError("INVALID_LOGIN", "Wrong email or password.", 401);
  return { user: user as User, token: await issueToken(user.id, "web") };
}

/** POST /api/eval/token: a fresh user with exactly this profile, plus a bearer token for MCP. */
export async function createEvalUser(input: unknown): Promise<{ user: User; token: string }> {
  const p = parseOrThrow(profileSchema, input);
  const [user] = await db
    .insert(users)
    .values({ id: randomUUID(), ...profileToRow({ ...p, name: p.name ?? "Eval user" }) })
    .returning();
  return { user: user as User, token: await issueToken(user.id, "eval") };
}

export async function updateProfile(user: User, input: unknown): Promise<User> {
  const p = parseOrThrow(profileSchema.partial(), input);
  // Only change the fields the caller actually SENT. profileSchema gives allergens/budget
  // defaults ([] / 500), and .partial() still applies them, so `p.allergens` is [] even when
  // allergens were not sent: trusting it would silently WIPE the user's allergies.
  const raw = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const sent = (k: keyof typeof p) => raw[k] !== undefined && raw[k] !== null;
  const movedCity = sent("city") && p.city !== user.city;
  const merged = parseOrThrow(profileSchema, {
    name: sent("name") ? p.name : user.name,
    city: sent("city") ? p.city : user.city,
    diet: sent("diet") ? p.diet : user.diet,
    allergens: sent("allergens") ? p.allergens : user.allergens,
    budget: sent("budget") ? p.budget : user.budget,
    // moving city without a new address/coordinates resets both to the new city's centre
    // (otherwise a user moved to Mumbai would still read "Bengaluru city centre")
    address: p.address || (movedCity ? undefined : user.addressText),
    lat: p.lat ?? (movedCity ? undefined : user.lat),
    lng: p.lng ?? (movedCity ? undefined : user.lng),
  });
  const [updated] = await db.update(users).set(profileToRow(merged)).where(eq(users.id, user.id)).returning();
  return updated as User;
}

export function publicProfile(u: User) {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    city: u.city,
    diet: u.diet,
    allergens: u.allergens,
    budget: u.budget,
    address: { text: u.addressText, lat: u.lat, lng: u.lng },
  };
}
