"use client";
// /profile -> PUT /api/profile. The ONLY place the delivery address can change (rule R9):
// no MCP tool and nothing Genie says can change it.
import { useState, type FormEvent } from "react";
import { useProfile } from "@/components/ProfileProvider";
import { ProfileFields, profileBody, type ProfileFormValues } from "@/components/ProfileFields";
import { Alert, Button, Field, Input } from "@/components/ui";
import { api, ApiError, goToLogin, type Profile } from "@/lib/client/api";

function toForm(p: Profile): ProfileFormValues {
  return { city: p.city, diet: p.diet, allergens: p.allergens, budget: String(p.budget), address: p.address.text };
}

export default function ProfilePage() {
  const { profile } = useProfile();
  if (!profile) return <p className="text-sm text-zinc-500">Loading your profile…</p>;
  // key: re-mount the form with fresh values if the profile is reloaded
  return <ProfileForm key={profile.id} profile={profile} />;
}

function ProfileForm({ profile }: { profile: Profile }) {
  const { setProfile } = useProfile();
  const [name, setName] = useState(profile.name);
  const [form, setForm] = useState<ProfileFormValues>(toForm(profile));
  const [status, setStatus] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setStatus(null);
    try {
      const body = profileBody(form);
      // Moving city: drop the old address unless a new one was typed (server resets to the city centre).
      const movedCity = form.city !== profile.city;
      const address = form.address.trim();
      const keepAddress = address && !(movedCity && address === profile.address.text);
      const updated = await api<Profile>("/api/profile", {
        method: "PUT",
        body: { ...body, name: name.trim() || profile.name, address: keepAddress ? address : `${form.city} city centre` },
      });
      setProfile(updated);
      setForm(toForm(updated));
      setStatus({ kind: "success", text: "Saved. Genie will use this from your next message." });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return goToLogin();
      setStatus({ kind: "error", text: err instanceof Error ? err.message : "Could not save." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-2xl">
      <h1 className="mb-1 text-xl font-semibold text-zinc-900">Your profile</h1>
      <p className="mb-5 text-sm text-zinc-600">Genie checks every dish against this before it goes in your cart.</p>
      <form onSubmit={submit} className="space-y-5 rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm">
        {status && <Alert kind={status.kind}>{status.text}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name">
            <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Email">
            <Input value={profile.email ?? ""} disabled className="bg-zinc-50 text-zinc-500" />
          </Field>
        </div>
        <ProfileFields value={form} onChange={setForm} />
        <Alert kind="info">
          <strong>Your address can only be changed here.</strong> Genie, other AI assistants and restaurant listings can
          never change where your food goes.
        </Alert>
        <div className="flex justify-end">
          <Button type="submit" disabled={busy}>
            {busy ? "Saving…" : "Save profile"}
          </Button>
        </div>
      </form>
    </div>
  );
}
