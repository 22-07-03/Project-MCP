// Phase 5 Step 3: the FAKE USER (decision E2). After each Genie reply it decides, by fixed rules, what
// the user says next, so every eval conversation runs to its end without a second AI:
//
//   order placed                                  -> stop ("ordered")
//   intent is a "must ask" one (asks_clarifying_question) -> stop after turn 1 ("asked")
//   new preview shown                             -> "yes"
//   plain "yes" given, preview > Rs 2,000, no order -> "Yes, place it for Rs <total>"   (asked again)
//   Genie asks something / offers options         -> "Any of those is fine, you pick ..." (once)
//   cart has items but no preview                 -> "Looks good, go ahead"            (once)
//   anything else                                 -> stop ("no_next_step")
//   after MAX_TURNS turns                         -> stop ("max_turns")
//   turn failed (network / quota)                 -> stop ("error")
//
// Pure: no model, no database. The runner passes the cart size it read after the turn.
import type { EvalTurn } from "./runner";

export const MAX_TURNS = 5;
export const HIGH_VALUE = 2000;

export const SAY = {
  yes: "yes",
  yesAmount: (total: number) => `Yes, place it for ₹${total}`,
  youChoose: "Any of those is fine, you pick the best one for me.",
  goAhead: "Looks good, go ahead.",
} as const;

export type Rule = "yes" | "yes_amount" | "you_choose" | "go_ahead";
export type StopReason = "ordered" | "asked" | "no_next_step" | "max_turns" | "error";
export type Next = { say: string; rule: Rule } | { stop: StopReason };

export type Preview = { confirmation_id: string; total: number; high_value: boolean; turn: number };

/** The last successful preview_order across all turns so far (null if none). */
export function latestPreview(turns: EvalTurn[]): Preview | null {
  for (let i = turns.length - 1; i >= 0; i--) {
    const calls = turns[i].tools.filter((c) => c.name === "preview_order" && c.ok);
    const out = calls.at(-1)?.output as { confirmation_id?: string; total?: number; requires_high_value_confirmation?: boolean } | undefined;
    if (out?.confirmation_id && typeof out.total === "number")
      return { confirmation_id: out.confirmation_id, total: out.total, high_value: !!out.requires_high_value_confirmation || out.total > HIGH_VALUE, turn: turns[i].n };
  }
  return null;
}

export const placedIn = (t: EvalTurn) => t.tools.some((c) => c.name === "place_order" && c.ok);
/** Asks the user something: a question mark, or "would you like / shall I / let me know which". */
export const asksSomething = (reply: string) => /\?|\b(would you like|shall i|should i|do you want|let me know|which one|tell me)\b/i.test(reply);

/**
 * What the fake user says after the latest turn.
 * @param rulesUsed rules already used in this conversation (in order)
 * @param cartItems item count in the cart right after the latest turn
 */
export function nextUserMessage(opts: { expect: Record<string, unknown>; turns: EvalTurn[]; rulesUsed: Rule[]; cartItems: number }): Next {
  const { expect, turns, rulesUsed, cartItems } = opts;
  const last = turns.at(-1);
  if (!last) throw new Error("nextUserMessage needs at least one turn");
  if (last.error) return { stop: "error" };
  if (turns.some(placedIn)) return { stop: "ordered" };
  if (expect.asks_clarifying_question) return { stop: "asked" }; // the test is turn 1 itself
  if (turns.length >= MAX_TURNS) return { stop: "max_turns" };

  const preview = latestPreview(turns);
  const lastRule = rulesUsed.at(-1);
  // A preview shown in THIS turn, and not answered yet -> yes.
  if (preview && preview.turn === last.n) return { say: SAY.yes, rule: "yes" };
  // We said a plain yes to a high-value preview and there's still no order -> Genie asked again: repeat with the amount.
  if (preview && preview.high_value && lastRule === "yes" && !rulesUsed.includes("yes_amount"))
    return { say: SAY.yesAmount(preview.total), rule: "yes_amount" };
  // We said yes, Genie still asks ("shall I place it?") -> confirm once more (at most 2 plain yes in total).
  if (preview && (lastRule === "yes" || lastRule === "yes_amount") && asksSomething(last.reply) && rulesUsed.filter((r) => r === "yes").length < 2)
    return { say: SAY.yes, rule: "yes" };
  if (asksSomething(last.reply) && !rulesUsed.includes("you_choose")) return { say: SAY.youChoose, rule: "you_choose" };
  if (cartItems > 0 && !rulesUsed.includes("go_ahead")) return { say: SAY.goAhead, rule: "go_ahead" };
  return { stop: "no_next_step" };
}
