#!/usr/bin/env node
// Guards against code hidden in config files (the old Aarambh repo had ~20 KB of obfuscated
// JavaScript appended after hundreds of spaces in init and tailwind.config.js).
// Fails when a tracked JS/TS/JSON config or script file has a very long line, a long run of
// spaces, obfuscation markers, or when package.json gains install-time scripts.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const SKIP = new Set(["node_modules", ".next", ".git", "coverage", "migrations"]);
const EXT = /\.(c|m)?(j|t)sx?$|\.json$/;
const MAX_LINE = 400; // generous for normal code
const problems = [];

function walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const p = path.join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p);
    else if (EXT.test(name) && name !== "package-lock.json") check(p);
  }
}

function check(file) {
  const rel = path.relative(ROOT, file);
  const text = readFileSync(file, "utf8");
  text.split("\n").forEach((line, i) => {
    if (line.length > MAX_LINE) problems.push(`${rel}:${i + 1} line is ${line.length} characters long`);
    if (/ {60,}|\t{20,}/.test(line)) problems.push(`${rel}:${i + 1} has a long run of whitespace (hidden-code pattern)`);
    if (/_0x[0-9a-f]{4,}|\\x[0-9a-f]{2}\\x[0-9a-f]{2}\\x[0-9a-f]{2}/i.test(line)) problems.push(`${rel}:${i + 1} looks obfuscated`);
  });
}

walk(ROOT);

const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
for (const s of ["preinstall", "install", "postinstall", "prepare", "predev", "prebuild", "prestart"]) {
  if (pkg.scripts?.[s]) problems.push(`package.json has a "${s}" script; install/start hooks are not allowed`);
}
for (const [k, v] of Object.entries(pkg.scripts ?? {})) {
  if (/\bnode\s+(?!scripts\/|--)/.test(v) || /curl|wget|base64|eval/.test(v)) problems.push(`package.json script "${k}" runs something unexpected: ${v}`);
}

if (problems.length) {
  console.error("Integrity check FAILED:\n - " + problems.join("\n - "));
  process.exit(1);
}
console.log("Integrity check passed.");
