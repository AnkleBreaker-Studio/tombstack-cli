# tombstack-upload

Offline crash uploader for native / custom-engine games (a stopgap until the native core,
or for engines other than Unity). At crash time, write the ingestion JSON body to a directory;
on next launch, drain it:

```bash
TOMBSTACK_BASE_URL=https://<host> TOMBSTACK_TOKEN=tmb_… node upload.mjs <crash-dir>
```

- 2xx → uploaded + file deleted · 400/413/422 (the server says the report is invalid) → dropped.
- 408/5xx → kept for the next run · 429 or no answer → that file and the rest of the queue are kept, the run ends.
- Any other answer (401 token refused, 402 spending cap, 403, 404 wrong base URL, …) → every file is
  kept, the run ends, exit code 1 with the server's reason.
- A file that is not a crash report (no `signature` / `stackHint`, e.g. a bug report) is never sent
  and stays in place (exit code 1).
- `TOMBSTACK_TIMEOUT_MS` (optional, default 30000) bounds each request.
- No dependencies; Node 18+. Same offline-first behavior the Unity SDK has built in.
