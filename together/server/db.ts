import { randomBytes, randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { config } from "./config.ts";

const db = new DatabaseSync(path.join(config.dataDir, "together.db"));
db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;");
db.exec(readFileSync(path.join(import.meta.dirname, "schema.sql"), "utf8"));

const cache = new Map<string, ReturnType<typeof db.prepare>>();
function stmt(sql: string) {
  let s = cache.get(sql);
  if (!s) cache.set(sql, (s = db.prepare(sql)));
  return s;
}
export type Row = Record<string, any>;
export const get = (sql: string, ...a: SQLInputValue[]) => stmt(sql).get(...a) as Row | undefined;
export const all = (sql: string, ...a: SQLInputValue[]) => stmt(sql).all(...a) as Row[];
export const run = (sql: string, ...a: SQLInputValue[]) => stmt(sql).run(...a);
export function tx<T>(f: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try { const r = f(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; }
}
export const newId = () => randomBytes(16).toString("base64url");
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O or 1/I
export const newCode = (n: number) => Array.from({ length: n }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
