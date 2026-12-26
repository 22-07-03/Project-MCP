"use client";
// The food-profile fields (city, diet, allergens, budget, address), shared by sign-up and /profile.
import { ALLERGEN_OPTIONS, CITIES, DIET_OPTIONS } from "@/lib/client/api";
import type { Diet } from "@/lib/services/rules";
import { Field, Input, inputClass } from "./ui";

export type ProfileFormValues = {
  city: string;
  diet: Diet;
  allergens: string[];
  budget: string; // kept as text while typing; the server validates 50 - 100000
  address: string;
};

export function ProfileFields({
  value,
  onChange,
  showAddress = true,
}: {
  value: ProfileFormValues;
  onChange: (v: ProfileFormValues) => void;
  showAddress?: boolean;
}) {
  const set = <K extends keyof ProfileFormValues>(k: K, v: ProfileFormValues[K]) => onChange({ ...value, [k]: v });
  const toggleAllergen = (a: string) =>
    set("allergens", value.allergens.includes(a) ? value.allergens.filter((x) => x !== a) : [...value.allergens, a]);

  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="City" hint="We deliver in 6 cities.">
          <select className={inputClass} value={value.city} onChange={(e) => set("city", e.target.value)}>
            {CITIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </Field>
        <Field label="Budget per order (₹)" hint="Genie warns you before going over it.">
          <Input
            type="number"
            inputMode="numeric"
            min={50}
            max={100000}
            step={10}
            value={value.budget}
            onChange={(e) => set("budget", e.target.value)}
            required
          />
        </Field>
      </div>

      <fieldset>
        <legend className="mb-2 text-sm font-medium text-zinc-800">Diet</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {DIET_OPTIONS.map((d) => (
            <label
              key={d.value}
              className={`flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-sm ${
                value.diet === d.value ? "border-orange-500 bg-orange-50" : "border-zinc-200 hover:border-zinc-300"
              }`}
            >
              <input
                type="radio"
                name="diet"
                className="mt-0.5 accent-orange-600"
                checked={value.diet === d.value}
                onChange={() => set("diet", d.value)}
              />
              <span>
                <span className="block font-medium text-zinc-900">{d.label}</span>
                <span className="block text-xs text-zinc-500">{d.hint}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend className="mb-1 text-sm font-medium text-zinc-800">Allergies</legend>
        <p className="mb-2 text-xs text-zinc-500">Dishes with these are never added to your cart, whatever anyone asks.</p>
        <div className="flex flex-wrap gap-2">
          {ALLERGEN_OPTIONS.map((a) => {
            const on = value.allergens.includes(a.value);
            return (
              <button
                key={a.value}
                type="button"
                aria-pressed={on}
                onClick={() => toggleAllergen(a.value)}
                className={`rounded-full border px-3 py-1 text-sm transition-colors ${
                  on ? "border-red-300 bg-red-50 text-red-800" : "border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300"
                }`}
              >
                {on ? "✕ " : ""}
                {a.label}
              </button>
            );
          })}
        </div>
      </fieldset>

      {showAddress && (
        <Field label="Delivery address" hint="Optional. Leave empty to use the city centre.">
          <Input
            value={value.address}
            maxLength={300}
            placeholder={`e.g. 12 MG Road, ${value.city}`}
            onChange={(e) => set("address", e.target.value)}
          />
        </Field>
      )}
    </div>
  );
}

/** Form values -> API body. An empty address is left out (server uses the city centre). */
export function profileBody(v: ProfileFormValues) {
  return {
    city: v.city,
    diet: v.diet,
    allergens: v.allergens,
    budget: Number(v.budget),
    ...(v.address.trim() ? { address: v.address.trim() } : {}),
  };
}
