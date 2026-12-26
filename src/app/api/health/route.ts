// GET /api/health: is the app up, and how is it configured? Never returns secret values.
import { connection } from "next/server";

export async function GET() {
  await connection(); // always run at request time, never prerender
  const status: Record<string, unknown> = { app: "ok" };
  try {
    const { sql } = await import("@/lib/db");
    const rows = await sql`select (select count(*) from restaurants)::int as restaurants, (select count(*) from dishes)::int as dishes`;
    status.database = { ok: true, restaurants: rows[0].restaurants, dishes: rows[0].dishes };
  } catch (e) {
    // the full error stays in the server log: it can name the database host
    console.error("health: database check failed", e);
    status.database = { ok: false, error: "database not reachable (see server log)" };
  }
  const { genieModel, llmKeyPresent } = await import("@/lib/genie/model");
  status.llm = { model: genieModel().id, key_set: llmKeyPresent() };
  const { clockNow, openHoursEnforced } = await import("@/lib/services/rules");
  const ist = new Date(clockNow().getTime() + 330 * 60_000);
  status.open_hours = {
    enforced: openHoursEnforced(),
    time_ist: `${String(ist.getUTCHours()).padStart(2, "0")}:${String(ist.getUTCMinutes()).padStart(2, "0")}`,
    pinned: !!process.env.OPEN_HOURS_TEST_TIME,
  };
  status.region = process.env.VERCEL_REGION ?? "local";
  status.version = process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? "local";
  return Response.json(status, { status: status.database && (status.database as { ok: boolean }).ok ? 200 : 503 });
}
