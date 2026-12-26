"use client";
// /signup -> POST /api/auth/signup with the food profile (diet + allergies are asked up front:
// Genie relies on them from the very first message). Then straight to the chat.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { ProfileFields, profileBody, type ProfileFormValues } from "@/components/ProfileFields";
import { Alert, Button, Field, Input } from "@/components/ui";
import { api } from "@/lib/client/api";

export default function SignupPage() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [profile, setProfile] = useState<ProfileFormValues>({
    city: "Bengaluru",
    diet: "veg",
    allergens: [],
    budget: "500",
    address: "",
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/api/auth/signup", { body: { name: name.trim() || undefined, email, password, ...profileBody(profile) } });
      router.replace("/chat");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create your account.");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      <h1 className="text-xl font-semibold text-zinc-900">Create your account</h1>
      {error && <Alert>{error}</Alert>}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name">
          <Input autoComplete="name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} autoFocus />
        </Field>
        <Field label="Email">
          <Input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </Field>
      </div>
      <Field label="Password" hint="At least 8 characters.">
        <Input
          type="password"
          autoComplete="new-password"
          minLength={8}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
      </Field>

      <div className="border-t border-zinc-100 pt-5">
        <h2 className="mb-3 text-sm font-semibold text-zinc-900">Your food profile</h2>
        <ProfileFields value={profile} onChange={setProfile} />
      </div>

      <Button type="submit" disabled={busy} className="w-full">
        {busy ? "Creating account…" : "Create account"}
      </Button>
      <p className="text-center text-sm text-zinc-600">
        Already have an account?{" "}
        <Link href="/login" className="font-medium text-orange-700 hover:underline">
          Log in
        </Link>
      </p>
    </form>
  );
}
