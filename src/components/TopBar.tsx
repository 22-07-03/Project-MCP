"use client";
// Top bar for logged-in pages: logo, Chat / Profile tabs, log out, and a strip that always shows
// WHERE we deliver and WHAT the user can eat (so the rules Genie follows are visible).
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { allergenLabel, dietLabel } from "@/lib/client/api";
import { clearSavedChats } from "@/lib/client/chat-display";
import { useProfile } from "./ProfileProvider";
import { Button, Chip, Logo } from "./ui";

export function TopBar() {
  const pathname = usePathname();
  const { profile, error } = useProfile();
  const [leaving, setLeaving] = useState(false);

  async function logout() {
    setLeaving(true);
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    // Log out = forget this device's saved chats (shared computers). An EXPIRED session keeps the
    // chat (goToLogin), so logging back in picks up where you left off.
    clearSavedChats(window.localStorage);
    // Full page load on purpose: wipes everything held in memory (profile, later the chat).
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.href = "/login";
  }

  const tab = (href: string, label: string) => (
    <Link
      href={href}
      className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
        pathname === href ? "bg-orange-50 text-orange-700" : "text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900"
      }`}
    >
      {label}
    </Link>
  );

  return (
    <header className="border-b border-zinc-200 bg-white">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3">
        <Link href="/chat" aria-label="Twiggy Genie home">
          <Logo />
        </Link>
        <nav className="flex items-center gap-1">
          {tab("/chat", "Chat")}
          {tab("/profile", "Profile")}
          <Button variant="ghost" onClick={logout} disabled={leaving} className="ml-1">
            {leaving ? "Logging out…" : "Log out"}
          </Button>
        </nav>
      </div>

      <div className="border-t border-zinc-100 bg-zinc-50">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-2 px-4 py-2 text-sm text-zinc-600">
          {error && <span className="text-red-700">{error}</span>}
          {!profile && !error && <span className="text-zinc-400">Loading your profile…</span>}
          {profile && (
            <>
              <span className="mr-1">
                Delivering to <span className="font-medium text-zinc-900">{profile.address.text}</span>
                {!profile.address.text.toLowerCase().includes(profile.city.toLowerCase()) && <>, {profile.city}</>}
              </span>
              <Chip tone="green">{dietLabel(profile.diet)}</Chip>
              {profile.allergens.map((a) => (
                <Chip key={a} tone="red">
                  No {allergenLabel(a).toLowerCase()}
                </Chip>
              ))}
              <Chip>Budget ₹{profile.budget}</Chip>
              {pathname !== "/profile" && (
                <Link href="/profile" className="ml-1 text-xs font-medium text-orange-700 hover:underline">
                  Edit
                </Link>
              )}
            </>
          )}
        </div>
      </div>
    </header>
  );
}
