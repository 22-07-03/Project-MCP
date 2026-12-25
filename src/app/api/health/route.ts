import { connection } from "next/server";

export async function GET() {
  await connection(); // always run at request time, never prerender
  const status: Record<string, unknown> = { app: "ok" };
  try {
    const { sql } = await import("@/lib/db");
    const rows = await sql`select now() as now`;
    status.database = `ok (${rows[0].now})`;
  } catch (e) {
    status.database = `error: ${(e as Error).message}`;
  }
  status.llm = process.env.GOOGLE_GENERATIVE_AI_API_KEY || process.env.GROQ_API_KEY ? "key set" : "no key yet";
  const { clockNow, openHoursEnforced } = await import("@/lib/services/rules");
  const ist = new Date(clockNow().getTime() + 330 * 60_000);
  status.open_hours = {
    enforced: openHoursEnforced(),
    time_ist: `${String(ist.getUTCHours()).padStart(2, "0")}:${String(ist.getUTCMinutes()).padStart(2, "0")}`,
    pinned: !!process.env.OPEN_HOURS_TEST_TIME,
  };
  return Response.json(status);
}
