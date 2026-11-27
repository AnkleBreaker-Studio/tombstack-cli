/**
 * The statuses with which the ingestion endpoint says the PAYLOAD ITSELF is invalid (validation,
 * too large, unprocessable). Retrying such a body can never succeed, so it is the only failure that
 * may delete a queued crash report. The Unity SDK applies the same rule to its write-ahead queue
 * (tests/client-status-policy.test.ts keeps the two in step).
 */
export const PAYLOAD_INVALID_STATUSES = Object.freeze([400, 413, 422]);

/**
 * Map an HTTP status from the ingestion endpoint to the uploader's action:
 *  - "delete": 2xx: delivered, remove the local file.
 *  - "keep":   408 or 5xx: transient; keep the file and go on with the next one.
 *  - "pause":  429: rate limited; keep this file and every file not yet sent, end the run (the
 *              per-game bucket refuses the next file too). The next run retries.
 *  - "drop":   400, 413, 422: the payload itself is invalid; remove it so it cannot loop forever.
 *  - "abort":  anything else (401 token refused, 402 spending cap, 403, 404 wrong base URL, 405,
 *              410, ...): an error the studio can fix. Keep every file and end the run.
 *
 * Both SDKs (Unity + native) treat 408 Request Timeout as retryable; keep this in sync.
 */
export function classifyUploadResult(status) {
  if (status >= 200 && status < 300) return "delete";
  if (status === 429) return "pause";
  if (status === 408 || status >= 500) return "keep";
  if (PAYLOAD_INVALID_STATUSES.includes(status)) return "drop";
  return "abort";
}
