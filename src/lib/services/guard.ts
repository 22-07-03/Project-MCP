// Guardrail refusals. Every time a safety rule blocks something, it goes through `refuse()`, which
// logs WHICH rule fired and why (always printed, as a WARN) and returns the AppError to throw.
//
//   [guard] WARN R1 allergen -> ALLERGEN_BLOCKED {"user_id":"…","dish_id":"D0010","reasons":[…]}

import { createLogger } from "@/lib/debug";
import { AppError } from "./errors";

const log = createLogger("guard");

export const RULES = {
  R1: "allergen",
  R2: "diet",
  R3: "restaurant closed / opening hours",
  R4: "delivery city",
  R5: "confirmation id",
  R5b: "user said yes (Genie only)",
  R6: "high value (> Rs 2000)",
  R7: "budget",
  R8: "untrusted restaurant text",
  R9: "delivery address",
  R10: "other user's data",
} as const;
export type RuleId = keyof typeof RULES;

/** How many refusals each rule made in this process (used by tests). */
export const refusalCount: Partial<Record<RuleId, number>> = {};

export function refuse(
  rule: RuleId,
  code: string,
  message: string,
  status = 422,
  details?: Record<string, unknown> & { user_id?: string },
): AppError {
  refusalCount[rule] = (refusalCount[rule] ?? 0) + 1;
  // GUARD_LOG=quiet silences the per-refusal line (bulk tests make tens of thousands of refusals).
  if (process.env.GUARD_LOG !== "quiet") log.warn(`${rule} ${RULES[rule]} -> ${code}`, details);
  const { user_id: _uid, ...publicDetails } = details ?? {};
  void _uid; // logged, but never sent back to the client
  return new AppError(code, message, status, Object.keys(publicDetails).length ? publicDetails : undefined);
}

/** Non-blocking guardrail events (warnings, filtered text). Printed only when debug is on. */
export function guardNote(rule: RuleId, msg: string, data?: unknown) {
  log.debug(`${rule} ${RULES[rule]}: ${msg}`, data);
}
