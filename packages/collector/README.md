# Patch usage-stats collector

Receives the anonymous batches described in `spec/21-logging-and-telemetry.md` from installs that opted in. It validates each batch against `TelemetryBatch` (`@patch/wire`), adds it into that day's totals and keeps nothing per install: install ids are hashed with the day, held only to count each install once, and deleted the next day. Day totals are kept for 90 days.

```
COLLECTOR_DATA_DIR=/var/lib/patch-collector PORT=8787 node dist/main.js
```

`POST /v1/batch` (204 on success, 422 on a batch with a field that is not on the list), `GET /healthz`.
