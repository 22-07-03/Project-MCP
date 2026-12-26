import { neon } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set. Locally: copy .env.example to .env.local and fill it in. On Vercel: Project -> Settings -> Environment Variables, then redeploy.");

export const sql = neon(url);
export const db = drizzle({ client: sql });
