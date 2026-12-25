import { connection } from "next/server";

export async function GET() {
  await connection(); // always run at request time, never prerender
  const status: Record<string, string> = { app: "ok" };
  try {
    const { sql } = await import("@/lib/db");
    const rows = await sql`select now() as now`;
    status.database = `ok (${rows[0].now})`;
  } catch (e) {
    status.database = `error: ${(e as Error).message}`;
  }
  status.llm = process.env.GOOGLE_GENERATIVE_AI_API_KEY || process.env.GROQ_API_KEY ? "key set" : "no key yet";
  return Response.json(status);
}
