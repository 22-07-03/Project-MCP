// Phase 4, Step 3: page redirects (Next 16 "proxy", formerly middleware).
//
// An OPTIMISTIC check only: it looks at whether the session cookie exists, not whether it is
// valid (that would need the database). The real check happens in every API route
// (requireUser). If the cookie is stale, the page's first API call gets 401, the client clears
// the cookie and goes to /login, so there is no redirect loop.
import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE } from "@/lib/session-cookie";

const APP_PAGES = ["/chat", "/profile"]; // need a login
const AUTH_PAGES = ["/login", "/signup"]; // only for logged-out users

export function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  const loggedIn = req.cookies.has(SESSION_COOKIE);
  const go = (path: string) => NextResponse.redirect(new URL(path, req.url));

  if (pathname === "/") return go(loggedIn ? "/chat" : "/login");
  if (!loggedIn && APP_PAGES.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
    return go(`/login?next=${encodeURIComponent(pathname + search)}`);
  }
  if (loggedIn && AUTH_PAGES.includes(pathname)) return go("/chat");
  return NextResponse.next();
}

export const config = {
  matcher: ["/", "/chat/:path*", "/profile/:path*", "/login", "/signup"],
};
