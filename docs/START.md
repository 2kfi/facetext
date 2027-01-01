# Start FaceText (dev)

## Fastest path (SQLite, no Docker)

### 1. Start the server
```bash
cd src/server
npm install
DB_PATH=./facetext.dev.sqlite PORT=3000 node --experimental-strip-types src/index.ts
```

Environment (optional):
```bash
export PORT=3000
export DB_PATH=./facetext.dev.sqlite
export PUBLIC_BASE_URL=http://localhost:3000
# media local (default): MEDIA_LOCAL_DIR=./uploads
```

### 2. Start the web app
```bash
cd src/web
npm ci
npm run dev
```
Open the printed local URL (usually `http://localhost:5173`). Vite proxies API/WS routes to `http://localhost:3000` (see `src/web/vite.config.ts`), so no `VITE_API_BASE_URL`/`VITE_WS_URL` override is needed for this split-dev setup.

### 3. Use it
1. Sign up user A.
2. In a second browser/incognito, sign up user B.
3. Search username and start a DM.
4. Send messages/media.
5. Click **Live** for video-overlay (video-only). For cross-network calls configure TURN.

## With Postgres + Coturn (Docker)
```bash
cd infra
cp .env.example .env
# set COTURN_STATIC_AUTH_SECRET / TURN_SHARED_SECRET (same value) and TURN_PUBLIC_HOST/COTURN_EXTERNAL_IP
# generate certs per infra/coturn/certs/README.md
docker compose up -d
```

Run server with Postgres by using the Postgres adapter/tests config as appropriate for your deployment; local dev defaults to SQLite.

## Android
```bash
cd src/android
JAVA_HOME=/usr/lib/jvm/java-17-openjdk ANDROID_HOME=/path/to/android-sdk ./gradlew :app:assembleDebug
```
- Emulator default API base: `http://10.0.2.2:3000/` (Gradle property `API_BASE_URL`).
- APK: `app/build/outputs/apk/debug/app-debug.apk`.

## Smoke checks
```bash
# server
cd src/server && npx tsc -p tsconfig.json --noEmit
# web
cd src/web && npm run build
```
