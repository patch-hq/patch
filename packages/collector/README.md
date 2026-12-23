# Patch usage-stats collector

Receives the anonymous batches described in `spec/21-logging-and-telemetry.md` from installs that opted in. It validates each batch against `TelemetryBatch` (`@patch/wire`), adds it into that day's totals and keeps nothing per install: install ids are hashed with the day, held only to count each install once, and deleted the next day. Day totals are kept for 90 days.

```
COLLECTOR_DATA_DIR=/var/lib/patch-collector PORT=8787 node dist/main.js
```

`POST /v1/batch` (204 on success, 422 on a batch with a field that is not on the list, a day that has not happened or an impossible count, 429 past the rate limit, 503 once a day has counted all the installs it may), `GET /healthz`. Every limit is in `src/limits.ts`.

Behind a reverse proxy on the same machine, set `COLLECTOR_TRUSTED_PROXY` to `x-forwarded-for` or `cf-connecting-ip`; without it every caller shares the proxy's address and its limit.
