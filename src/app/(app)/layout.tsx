// Layout for logged-in pages (/chat, /profile): profile context + top bar.
// The proxy (src/proxy.ts) already sent logged-out visitors to /login.
import { ProfileProvider } from "@/components/ProfileProvider";
import { TopBar } from "@/components/TopBar";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <ProfileProvider>
      <div className="flex min-h-screen flex-col bg-zinc-50">
        <TopBar />
        <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-4 py-6">{children}</main>
      </div>
    </ProfileProvider>
  );
}
