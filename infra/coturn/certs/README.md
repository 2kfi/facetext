# Coturn TLS certs (dev)

`turnserver.conf` enables TURN/TLS on port 5349 and expects:

- `cert.pem` (dev-only self-signed localhost cert — **gitignored, generate locally**)
- `pkey.pem` (dev-only throwaway key for that self-signed cert — **gitignored, never commit private keys**)

Chief integration decision: private keys are never committed, even throwaway dev ones.
On a fresh checkout, run the openssl command below once before `docker compose up`.
For local development TLS only. **Do not use in production.**

To replace with real certs (prod) or regenerate:

```sh
cd infra/coturn/certs
openssl req -x509 -newkey rsa:2048 -sha256 -days 3650 -nodes \
  -keyout pkey.pem -out cert.pem \
  -subj "/CN=facetext-local-dev" \
  -addext "subjectAltName=DNS:localhost,IP:127.0.0.1"
chmod 644 pkey.pem  # dev-only; container must be able to read it
```

Then start infra from `infra/`:

```sh
docker compose --env-file .env.example config
docker compose --env-file .env.example up -d
```

Notes:
- Self-signed certs are for local dev only. Use real certs in prod (mount path stays the same).
- If you only need STUN/TURN UDP for a quick local test, you may temporarily comment the `cert=`/`pkey=` lines and the `5349:5349/tcp` mapping; TURN/TLS will then be unavailable.
- Never commit real private keys or real secrets.
