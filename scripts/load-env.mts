// Loads local .env when present without overriding already-set environment variables.
import { existsSync } from "node:fs";

if (existsSync(".env")) {
  process.loadEnvFile(".env");
}
