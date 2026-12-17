// Creates (or resets) an admin login for the CS dashboard.
// Usage: npm run create-admin -- --email you@taxlegit.com --name "Your Name"
// The password is read from the SEED_ADMIN_PASSWORD env var, or a strong one is generated and printed once.
import "./load-env.mts";
import { randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import postgres from "postgres";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}

const email = (arg("email") ?? process.env.SEED_ADMIN_EMAIL ?? "").trim().toLowerCase();
const name = (arg("name") ?? process.env.SEED_ADMIN_NAME ?? "Admin").trim();
if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
  console.error("Give an email: npm run create-admin -- --email you@example.com --name \"Your Name\"");
  process.exit(1);
}
const generated = !process.env.SEED_ADMIN_PASSWORD;
const password = process.env.SEED_ADMIN_PASSWORD || randomBytes(12).toString("base64url");
if (password.length < 10) {
  console.error("SEED_ADMIN_PASSWORD must be at least 10 characters.");
  process.exit(1);
}

const sql = postgres(process.env.DIRECT_URL || process.env.DATABASE_URL || "", { max: 1, prepare: false });
const hash = await bcrypt.hash(password, 12);
await sql`
  insert into staff_users (id, name, email, password_hash, role, active)
  values (${randomUUID().replace(/-/g, "")}, ${name}, ${email}, ${hash}, 'ADMIN', true)
  on conflict (email) do update set password_hash = excluded.password_hash, role = 'ADMIN', active = true, failed_logins = 0, locked_until = null`;
await sql.end();
console.log(`Admin ready: ${email}`);
if (generated) console.log(`Temporary password (shown once, change it after signing in): ${password}`);
