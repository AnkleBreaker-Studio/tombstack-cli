#!/usr/bin/env node
/**
 * tombstack-upload — offline crash uploader for native / custom-engine games.
 *
 * At crash time, write a JSON sidecar (the /api/v1/ingest/crashes body) into a directory.
 * On the next launch, run this to drain the directory:
 *
 *   TOMBSTACK_BASE_URL=https://<host> TOMBSTACK_TOKEN=tmb_… node upload.mjs <crash-dir>
 *
 * - 2xx                    → uploaded, file deleted.
 * - 400 / 413 / 422        → the server says the payload itself is invalid: file dropped.
 * - 408 / 5xx              → kept for the next run; the run goes on with the next file.
 * - 429, or no answer      → kept, together with every file not sent yet; the run ends.
 * - any other status       → (401 token refused, 402 spending cap, 404 wrong base URL, …) every
 *                            file is kept, the run ends, and the exit code is 1 with the reason.
 * - a file that is not a crash report (no `signature` / `stackHint`) is never sent and stays.
 *
 * Exit code: 0 when every file was delivered, dropped as invalid or kept for a transient reason;
 * 1 when the run stopped on an error to fix, or a file in the folder is not a crash report;
 * 2 on a usage error. TOMBSTACK_TIMEOUT_MS (optional, default 30000) bounds each request.
 *
 * No dependencies; needs Node 18+ (global fetch). This is the same offline-first behavior the
 * Unity SDK has built in — a stopgap for engines without the native core.
 */
import { readdir, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { classifyUploadResult } from "../lib/upload-classify.mjs";

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 10 * 60_000;
// Server text is printed to a terminal: bounded, and stripped of control characters.
const MAX_REASON_CHARS = 300;

const BASE = (process.env.TOMBSTACK_BASE_URL ?? "").replace(/\/$/, "");
const TOKEN = process.env.TOMBSTACK_TOKEN ?? "";
const TIMEOUT_MS = parseTimeout(process.env.TOMBSTACK_TIMEOUT_MS);
const dir = process.argv[2];

if (!BASE || !TOKEN || !dir) {
  console.error("usage: TOMBSTACK_BASE_URL=https://host TOMBSTACK_TOKEN=tmb_… node upload.mjs <crash-dir>");
  process.exit(2);
}

const endpoint = `${BASE}/api/v1/ingest/crashes`;
let uploaded = 0;
let pending = 0;
let dropped = 0;
const notCrashReports = [];
let stopReason = null; // set when the run ends early and every remaining file is kept
let mustFix = false; // the stop reason is an error the studio has to fix (exit code 1)

let files;
try {
  files = (await readdir(dir)).filter((f) => f.endsWith(".json"));
} catch (e) {
  console.error(`tombstack-upload: cannot read ${dir}: ${e instanceof Error ? e.message : e}`);
  process.exit(2);
}

for (let i = 0; i < files.length; i++) {
  const f = files[i];
  const path = join(dir, f);

  let body;
  try {
    body = await readFile(path, "utf8");
  } catch {
    pending++; // unreadable right now (locked, permissions): keep it for the next run
    continue;
  }
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    console.error(`drop ${f}: not valid JSON`);
    await safeUnlink(path);
    dropped++;
    continue;
  }
  if (!isCrashReport(parsed)) {
    // A bug report or any other body posted here is refused (400), and a 400 deletes. Leave it.
    notCrashReports.push(f);
    continue;
  }

  let res;
  let text = "";
  try {
    res = await fetch(endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    text = await res.text();
  } catch {
    if (!res) {
      // No answer (offline, DNS, refused, timeout): every later file would wait for the same timeout.
      pending += files.length - i;
      stopReason = "the endpoint did not answer";
      break;
    }
    // The status arrived but the body did not: classify on the status alone.
  }

  const action = classifyUploadResult(res.status);
  if (action === "delete") {
    await safeUnlink(path);
    uploaded++;
  } else if (action === "keep") {
    pending++; // transient — keep for next run
  } else if (action === "drop") {
    console.error(`drop ${f}: ${describe(res.status, text)}`);
    await safeUnlink(path);
    dropped++;
  } else if (action === "pause") {
    const retryAfter = cleanText(res.headers.get("retry-after") ?? "");
    pending += files.length - i;
    stopReason = `rate limited (HTTP 429)${retryAfter ? `, retry after ${retryAfter}s` : ""}`;
    break;
  } else {
    pending += files.length - i;
    stopReason = describe(res.status, text);
    mustFix = true;
    break;
  }
}

if (stopReason) {
  const kept = `${pending} file(s) kept in ${dir}`;
  // "none of them": files delivered or dropped as invalid earlier in this run were deleted, as they should be.
  if (mustFix) console.error(`tombstack-upload: stopped on ${stopReason}. ${kept}; none of them was deleted.`);
  else console.error(`tombstack-upload: stopped: ${stopReason}. ${kept} for the next run.`);
}
if (notCrashReports.length > 0) {
  console.error(
    `tombstack-upload: ${notCrashReports.length} file(s) are not crash reports and were left in place ` +
      `(this tool posts to /api/v1/ingest/crashes only): ${notCrashReports.join(", ")}`,
  );
}

const skipped = notCrashReports.length > 0 ? `, ${notCrashReports.length} skipped` : "";
console.log(
  `tombstack-upload: ${uploaded} uploaded, ${pending} pending, ${dropped} dropped${skipped} (${files.length} total)`,
);
// exitCode, not exit(): exit() can cut off output still being written to a pipe.
process.exitCode = mustFix || notCrashReports.length > 0 ? 1 : 0;

/** A crash body carries the two fields the crash endpoint requires and a bug report never has. */
function isCrashReport(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof value.signature === "string" &&
    value.signature.length > 0 &&
    typeof value.stackHint === "string" &&
    value.stackHint.length > 0
  );
}

/** "HTTP 402: spend_cap_reached — Spending cap reached. — new data is accepted again at …". */
function describe(status, text) {
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON (a proxy page, an empty body): the status says enough */
  }
  const parts = [];
  if (json !== null && typeof json === "object") {
    if (typeof json.error === "string") parts.push(json.error);
    if (typeof json.message === "string" && json.message !== json.error) parts.push(json.message);
    if (typeof json.resumesAt === "string") parts.push(`new data is accepted again at ${json.resumesAt}`);
  }
  const reason = cleanText(parts.join(" — "));
  return reason ? `HTTP ${status}: ${reason}` : `HTTP ${status}`;
}

function cleanText(value) {
  // eslint-disable-next-line no-control-regex
  return String(value).replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, MAX_REASON_CHARS);
}

function parseTimeout(raw) {
  const ms = Number(raw);
  return Number.isInteger(ms) && ms > 0 && ms <= MAX_TIMEOUT_MS ? ms : DEFAULT_TIMEOUT_MS;
}

async function safeUnlink(path) {
  try {
    await unlink(path);
  } catch {
    /* best-effort */
  }
}
