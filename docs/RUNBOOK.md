# FaceText v1 runbook (chief-verified)

## What is verified
- Server: `npx tsc -p src/server/tsconfig.json --noEmit` clean; node test suites pass (auth, conversations, messages, users, reactions, TURN, WS gateway, storage/media, db) — 32 pass / 0 fail.
- Web: `npm --prefix src/web run build` passes (Vite production build).
- Invariants: no `RECORD_AUDIO` permission in Android manifest (only comment). No draft persistence/logging in server code (ephemeral WS/DC relay only). Live web getUserMedia is video-only (`audio:false`).

## Run locally
1. Server: `cd src/server && DB_PATH=./facetext.dev.sqlite PORT=3000 node --experimental-strip-types src/index.ts` (runs migrations on boot).
2. Web: `cd src/web && VITE_API_BASE_URL=http://localhost:3000 VITE_WS_URL=ws://localhost:3000/ws npm run dev`.
3. Infra (Postgres+Coturn): `cd infra && cp .env.example .env` (set real secrets), generate TLS certs per `infra/coturn/certs/README.md`, then `docker compose up -d`.

## Required env (prod)
- `TURN_SHARED_SECRET` == `COTURN_STATIC_AUTH_SECRET` (HMAC TURN REST creds). Set `TURN_PUBLIC_HOST` / `COTURN_EXTERNAL_IP` to reachable public/LAN IP.
- `PUBLIC_BASE_URL`, `S3_ENDPOINT/BUCKET/REGION/ACCESS_KEY/SECRET` for S3 mode (else local MEDIA_LOCAL_DIR).
- `DB_PATH` for SQLite dev; Postgres adapter exists (use `TEST_POSTGRES_URL` in tests).

## Known gaps / blockers (honest)
- Android app is source-complete for scaffolded features but **not compile-verified here** (machine has only JDK 25, no Android SDK). Real WebRTC media transport on Android needs WebRTC SDK + camera capturer gradle deps and runtime validation.
- Group live calls: server WS live-session registry enforces cap 6 and relays signals; web UI currently implements 1:1 live flow (mesh group UI not finished). Needs 2+ real clients + reachable TURN for network proof.
- Real two-device/browser TURN end-to-end proof not run in this environment.
- Push notifications, E2E encryption, SFU, iOS are out of scope.
