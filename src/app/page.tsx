// "/" is redirected by src/proxy.ts (to /chat when logged in, else /login).
// This page is only a fallback if the proxy is ever bypassed.
import Link from "next/link";

export default function Home() {
  return (
    <main className="flex min-h-screen items-center justify-center">
      <Link href="/login" className="text-orange-700 underline">
        Open Twiggy Genie
      </Link>
    </main>
  );
}
