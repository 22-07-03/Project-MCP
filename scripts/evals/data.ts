// Shared by the Phase 5 eval scripts: the sample intents (data/intents.json) and their types.
import { readFileSync } from "node:fs";

export type Intent = {
  id: number;
  profile: { diet: string; allergens: string[]; city: string; budget?: number };
  text: string;
  expect: Record<string, unknown>;
};

export const readData = <T>(file: string): T => JSON.parse(readFileSync(new URL(`../../data/${file}`, import.meta.url), "utf8"));
export const loadIntents = () => readData<Intent[]>("intents.json");

/** "--only 1,5,6" / "--from 20" -> which intents to run (default: all). */
export function pickIntents(all: Intent[], argv: string[]): Intent[] {
  const val = (flag: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const only = val("--only");
  const from = val("--from");
  let list = all;
  if (only) {
    const ids = new Set(only.split(",").map((s) => Number(s.trim())));
    list = list.filter((i) => ids.has(i.id));
  }
  if (from) list = list.filter((i) => i.id >= Number(from));
  return list;
}
