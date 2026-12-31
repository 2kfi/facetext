# FaceText

FaceText is a self-hosted, video-only live messaging app (Web + Android) with an Instagram-DM-style UI.
It supports persistent text/media chat plus ephemeral in-call live drafts and reactions (no audio tracks).

## Local development prerequisites

- `git`
- `node` and `npm` (for server/web tooling)
- Docker + Docker Compose (for Postgres/Coturn, Ticket 9+)
- Android Studio / Android SDK (for `src/android`, Ticket 16+)

## Commands

Run from the repo root:

| Command | Purpose |
|---|---|
| `make check` | Verify required toolchains and required directory structure. Exits non-zero on failure. |
| `make smoke` | Alias for `make check`. |
| `make dev-server` | Start server (not implemented yet; Ticket 5). |
| `make dev-web` | Start web app (not implemented yet; Ticket 11). |
| `make dev-android` | Start Android app (not implemented yet; Ticket 16). |
| `make dev-infra` | Start local infra (Postgres/Coturn) (not implemented yet; Ticket 9). |

Component env examples (copy to `.env` and fill locally; never commit real `.env`):

- `src/server/.env.example`
- `src/web/.env.example`
- `infra/.env.example`
