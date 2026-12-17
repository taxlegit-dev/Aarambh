// Applies database migrations (src/db/migrations). Usage: npm run db:migrate
// Uses DIRECT_URL (Supabase direct connection, port 5432) when set, else DATABASE_URL.
import "./load-env.mts";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
if (!url) {
  console.error("Set DIRECT_URL or DATABASE_URL first.");
  process.exit(1);
}
const client = postgres(url, { max: 1, prepare: false });
await migrate(drizzle(client), { migrationsFolder: "src/db/migrations" });
await client.end();
console.log("Migrations applied.");
