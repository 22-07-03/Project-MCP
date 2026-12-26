// Name of the web session cookie. In its own file (no imports) so src/proxy.ts can use it
// without pulling the database code into the proxy bundle.
export const SESSION_COOKIE = "twiggy_token";
