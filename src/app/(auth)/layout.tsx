// Layout for /login and /signup: a centred card on a warm background.
import { Logo } from "@/components/ui";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-gradient-to-b from-orange-50 to-zinc-50 px-4 py-10">
      <div className="mb-6 text-center">
        <Logo />
        <p className="mt-2 text-sm text-zinc-600">Order food by chatting. Safe for your diet and allergies.</p>
      </div>
      <div className="w-full max-w-lg rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm sm:p-8">{children}</div>
    </div>
  );
}
