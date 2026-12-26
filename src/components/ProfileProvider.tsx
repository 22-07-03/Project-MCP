"use client";
// Loads the logged-in user's profile once (GET /api/profile) and shares it with the top bar,
// the profile page and (later) the chat. A 401 means the session is gone -> /login.
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, ApiError, goToLogin, type Profile } from "@/lib/client/api";

type ProfileState = {
  profile: Profile | null;
  error: string | null;
  setProfile: (p: Profile) => void;
  reload: () => Promise<void>;
};

const ProfileContext = createContext<ProfileState | null>(null);

export function ProfileProvider({ children }: { children: ReactNode }) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setProfile(await api<Profile>("/api/profile"));
      setError(null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return goToLogin();
      setError(e instanceof Error ? e.message : "Could not load your profile.");
    }
  }, []);

  useEffect(() => {
    // Load once on mount; setState happens after the fetch resolves, not synchronously.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void reload();
  }, [reload]);

  return <ProfileContext value={{ profile, error, setProfile, reload }}>{children}</ProfileContext>;
}

export function useProfile(): ProfileState {
  const ctx = useContext(ProfileContext);
  if (!ctx) throw new Error("useProfile must be used inside <ProfileProvider>");
  return ctx;
}
