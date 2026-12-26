// Tiny debug logger.
//
// On by default in development (npm run dev); off in production unless DEBUG=true.
// Turn it off locally with DEBUG=false in .env.local.
//
// Usage:
//   const log = createLogger("mcp:auth");
//   log.debug("checking token", { token: maskToken(raw) });
//   log.warn("rejected", { reason });
//
// Output looks like:
//   [12:04:05.123] [mcp:auth] DEBUG checking token {"token":"twg_AbCd…(36)"}
//
// Never log raw tokens, passwords or connection strings: use maskToken().

type Level = "debug" | "info" | "warn" | "error";

function debugEnabled(): boolean {
  const flag = process.env.DEBUG?.toLowerCase();
  if (flag === "true" || flag === "1") return true;
  if (flag === "false" || flag === "0") return false;
  return process.env.NODE_ENV !== "production";
}

function stamp(): string {
  return new Date().toISOString().slice(11, 23); // HH:MM:SS.mmm
}

function emit(level: Level, scope: string, msg: string, data?: unknown) {
  const line = `[${stamp()}] [${scope}] ${level.toUpperCase()} ${msg}`;
  const extra = data === undefined ? "" : ` ${safeJson(data)}`;
  if (level === "error") console.error(line + extra);
  else if (level === "warn") console.warn(line + extra);
  else console.log(line + extra);
}

function safeJson(data: unknown): string {
  try {
    const s = JSON.stringify(data);
    return s.length > 600 ? `${s.slice(0, 600)}…(+${s.length - 600} chars)` : s;
  } catch {
    return String(data);
  }
}

export type Logger = ReturnType<typeof createLogger>;

export function createLogger(scope: string) {
  return {
    /** Only printed when debug is enabled. */
    debug: (msg: string, data?: unknown) => {
      if (debugEnabled()) emit("debug", scope, msg, data);
    },
    /** Only printed when debug is enabled. */
    info: (msg: string, data?: unknown) => {
      if (debugEnabled()) emit("info", scope, msg, data);
    },
    /** Always printed. */
    warn: (msg: string, data?: unknown) => emit("warn", scope, msg, data),
    /** Always printed. */
    error: (msg: string, data?: unknown) => emit("error", scope, msg, data),
  };
}

/** "twg_AbCdEfGh…" -> "twg_AbCd…(36)": enough to tell tokens apart, useless to an attacker. */
export function maskToken(raw: string | null | undefined): string {
  if (!raw) return "(none)";
  return `${raw.slice(0, 8)}…(${raw.length})`;
}

/** Short id to follow one request through the logs. */
export function requestId(): string {
  return Math.random().toString(36).slice(2, 8);
}
