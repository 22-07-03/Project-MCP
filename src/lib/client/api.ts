// Browser-side helpers for calling our own REST API (cookie auth, same origin).
import { ALLERGENS, CITY_CENTERS, DIETS, type Diet } from "@/lib/services/rules";

/** The profile as GET /api/profile returns it (publicProfile on the server). */
export type Profile = {
  id: string;
  name: string;
  email: string | null;
  city: string;
  diet: Diet;
  allergens: string[];
  budget: number;
  address: { text: string; lat: number; lng: number };
};

export class ApiError extends Error {
  constructor(
    public code: string,
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

/** fetch + JSON + our error shape ({ error: { code, message } }) -> ApiError. */
export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers: init.body === undefined ? undefined : { "content-type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      credentials: "same-origin",
    });
  } catch {
    throw new ApiError("NETWORK", "Can't reach Twiggy. Check your connection and try again.", 0);
  }
  const data = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
  if (!res.ok) {
    throw new ApiError(data.error?.code ?? `HTTP_${res.status}`, data.error?.message ?? "Something went wrong.", res.status);
  }
  return data as T;
}

/** Session is missing or stale: clear the cookie (so the proxy won't bounce us back), go to /login. */
export async function goToLogin(): Promise<void> {
  await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
  const next = window.location.pathname + window.location.search;
  // Full page load on purpose: wipes everything held in memory for the old session.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  window.location.href = `/login?next=${encodeURIComponent(next)}`;
}

/** Only allow redirects inside our own app after login (no open redirect). */
export function safeNext(raw: string | null): string {
  return raw && raw.startsWith("/") && !raw.startsWith("//") && !raw.includes("\\") && !raw.startsWith("/login") && !raw.startsWith("/signup") ? raw : "/chat";
}

// ---- Labels for the forms (values come from the server's rules, so they always match) ----
export const CITIES = Object.keys(CITY_CENTERS);

export const DIET_OPTIONS: { value: Diet; label: string; hint: string }[] = DIETS.map((d) => ({
  value: d,
  ...{
    veg: { label: "Vegetarian", hint: "No meat, fish or egg" },
    jain: { label: "Jain", hint: "Vegetarian and Jain-friendly" },
    eggetarian: { label: "Eggetarian", hint: "Vegetarian plus egg" },
    nonveg: { label: "Non-vegetarian", hint: "Everything" },
  }[d],
}));

export const ALLERGEN_OPTIONS: { value: string; label: string }[] = ALLERGENS.map((a) => ({
  value: a,
  label: { dairy: "Dairy", gluten: "Gluten", soy: "Soy", peanut: "Peanut", tree_nut: "Tree nuts", egg: "Egg", shellfish: "Shellfish" }[a],
}));

export const dietLabel = (d: string) => DIET_OPTIONS.find((o) => o.value === d)?.label ?? d;
export const allergenLabel = (a: string) => ALLERGEN_OPTIONS.find((o) => o.value === a)?.label ?? a;
