# Tombstack CLI tools (Node 18+, no deps)

- **`uploader/upload.mjs`** — drain a directory of crash JSON sidecars to the ingestion endpoint (offline-first; for native/custom engines). Auth: a **per-game** ingest token (`tmb_…`). A file is deleted only once delivered or when the server says the report is invalid (400/413/422); a refused token, the spending cap or a wrong URL keeps every file and exits 1 with the reason.
- **`symbols/symbols.mjs`** — upload a single build symbol file (PDB/dSYM/.sym) to the symbol store from CI, with an explicit `debugId`. Auth: a **studio key** (`tmb_st_…`, write scope) + `TOMBSTACK_GAME_ID` — per-game tokens are ingest-only and can't upload symbols.
- **`symbols/symbols-zip.mjs`** — upload a whole symbols **archive** (Unity/Android `symbols.zip`); the server unzips it and extracts every module + debugId itself (no per-file metadata). Same studio-key + `TOMBSTACK_GAME_ID` auth. Use this for Android IL2CPP builds.
- **`doctor/doctor.mjs`** — post a synthetic crash + heartbeat, then read it back, to confirm an integration end to end. Auth: a **per-game** ingest token (`tmb_…`) for the two ingest steps. The read-back step needs a credential that **can read** — a studio key (`tmb_st_…`) plus `TOMBSTACK_GAME_ID`, or a per-game token explicitly granted the `read` scope — supplied as `TOMBSTACK_READ_TOKEN`. Without it that one step is reported as **skipped, not failed**: ingest-only is the default for a per-game token, so its 403 says nothing about the integration.

All read `TOMBSTACK_BASE_URL` + `TOMBSTACK_TOKEN` from the env; `symbols` also reads `TOMBSTACK_GAME_ID`; `doctor` optionally reads `TOMBSTACK_READ_TOKEN` (+ `TOMBSTACK_GAME_ID` when that is a studio key).

Run directly with `node` (they have zero dependencies), e.g.:

```bash
TOMBSTACK_BASE_URL=https://<host> TOMBSTACK_TOKEN=tmb_st_… TOMBSTACK_GAME_ID=<gameId> \
  node symbols/symbols.mjs GameAssembly.sym 1.5.0 GameAssembly.dll <debugId> windows
```

Published to the public **[AnkleBreaker-Studio/tombstack-cli](https://github.com/AnkleBreaker-Studio/tombstack-cli)** mirror (synced from this dir via `scripts/publish-cli-repo.ps1`), so CI can run the `bin` names with zero setup — no checkout, no `npm install`:

```bash
npx --yes --package github:AnkleBreaker-Studio/tombstack-cli tombstack-symbols <file> <build> <module> <debugId> [os]
```

Pin a release with `github:AnkleBreaker-Studio/tombstack-cli#v0.3.4` (the latest published tag; see `PUBLISHED.json`).

## Changes

### Unreleased

- `tombstack-upload` no longer deletes queued crash reports when the server refuses the token
  (401), the studio's spending cap is reached (402), access is refused (403) or the base URL is
  wrong (404). It keeps every file, stops, and exits with code 1 and the server's reason; for the
  spending cap that includes when new data is accepted again. A file is now deleted only once it is
  delivered, or when the server says the report itself is invalid (400, 413, 422).
- On a rate limit (429), or when the endpoint does not answer, the run ends and the remaining files
  are kept for the next run instead of being sent one after another into the same refusal.
- Each request times out after 30 seconds (set `TOMBSTACK_TIMEOUT_MS` to change it), so a stalled
  connection can no longer hang the step that runs the uploader.
- A file in the folder that is not a crash report, such as a bug report, is no longer posted to the
  crash endpoint, which refused it and got it deleted. It is left in place and listed, and the exit
  code is 1.
- A queued file that cannot be read at that moment (still locked by the game, permissions) is kept
  instead of deleted.

Earlier releases are summarised on <https://tombstack.com/changelog>.
