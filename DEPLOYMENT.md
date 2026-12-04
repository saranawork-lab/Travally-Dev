# Travally Provider-Neutral Production Deployment Guide

This guide covers deploying Travally (Next.js App Router + MongoDB + Redis + Elasticsearch) on any Node.js or serverless hosting provider (e.g., AWS ECS/EC2, Render, Railway, Fly.io, DigitalOcean App Platform, Vercel, or Netlify).

---

## 1. Build & Start Commands

- **Install dependencies**: `npm ci` (runs `postinstall` -> `prisma generate`)
- **Production build**: `npm run build`
- **Production start (long-running Node server)**: `npm run start` (listens on `PORT`, default `3000`)
- **Node.js runtime**: `>=20.0.0` (verified on Node `v24.19.0`)

---

## 2. Required Environment Variables

Configure these in your hosting provider's secret manager (never commit `.env` to Git; never expose DB credentials via `NEXT_PUBLIC_`):

### Core Application & Auth
- `NODE_ENV=production`
- `NEXT_PUBLIC_APP_URL=https://your-domain.example`
- `NEXT_PUBLIC_APP_NAME=Travally`
- `JWT_SECRET=<strong-random-64-char-secret>`
- `SESSION_EXPIRY_DAYS=90`
- `CRON_SECRET=<strong-random-64-char-secret>`

### MongoDB (Primary Source of Truth)
- `DATABASE_URL=mongodb+srv://<user>:<pass>@<cluster>.mongodb.net/travally?retryWrites=true&w=majority`
- `MONGODB_URI=<same as DATABASE_URL>`
- Optional pool tuning: `MONGO_MAX_POOL_SIZE=20`, `MONGO_MIN_POOL_SIZE=2`

### Redis (Caching, Sessions, Presence, Typing, Unread Counters, Rate Limiting)
- `REDIS_ENABLED=true`
- `REDIS_URL=rediss://default:<password>@<host>:<port>`
- **TLS**: `rediss://` automatically enables TLS with `rejectUnauthorized: true` (`src/lib/redis.ts`). Do not disable certificate validation.

### Elasticsearch (Search, Filtering, Autocomplete, Discovery)
- `ELASTICSEARCH_ENABLED=true`
- `ELASTICSEARCH_URL=https://<cluster-endpoint>:443`
- `ELASTICSEARCH_API_KEY=<least-privilege-api-key>`
- `ELASTICSEARCH_INDEX_PREFIX=travally`
- **Recommended API Key Privileges**: Scope the Elasticsearch API key to indices `travally-*` with `read`, `write`, `create_index`, and `manage` (for alias/index creation during `db:elasticsearch:init`). For runtime-only workers, `read`, `write`, `index`, `delete` on `travally-*` is sufficient.

### Optional Integrations
- OAuth (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `LINKEDIN_*`)
- Identity Verification (`IDENTITY_VERIFICATION_PROVIDER`, `NEETIX_API_KEY`, `NEETIX_BASE_URL`, `NEETIX_WEBHOOK_SECRET`)

---

## 3. Database Region Co-Location

Network RTT dominates latency when databases are in different regions:
- Deploy your **application server / serverless functions** in the **same cloud region** as **MongoDB Atlas**, **Redis Cloud**, and **Elasticsearch** (e.g., all in `ap-south-1` Mumbai for India traffic, or all in `us-east-1` N. Virginia for US traffic).
- Same-region Redis RTT is typically `< 2–5 ms` and Elasticsearch RTT is `< 15–30 ms`, compared to `50–70 ms` across nearby regions or `280+ ms` cross-continent.

---

## 4. Connection Reuse & Serverless Behavior

- **Long-Running Node (`npm run start`)**: `src/lib/db.ts`, `src/lib/mongo.ts`, `src/lib/redis.ts`, and `src/lib/elasticsearch.ts` store singletons on `globalThis`, reusing MongoDB connection pools, Redis TCP/TLS sockets (`keepAlive: 30000`), and Elasticsearch HTTP keep-alive connections across all requests.
- **Serverless (Lambda / Functions)**: Cold starts establish initial connections once per warm container (`~280–860 ms` cold connect), then reuse them for subsequent invocations. Critical session cache writes use bounded awaits (`150 ms` max) so Lambda freezes do not drop session writes.

---

## 5. Scheduled Background Jobs (Cron)

Creating the API routes does **not** automatically schedule them. Configure an external scheduler (GitHub Actions, Render Cron, Railway Cron, AWS EventBridge, or Linux `crontab`) to call both endpoints with `Authorization: Bearer $CRON_SECRET`:

1. **Elasticsearch Outbox Synchronization** (every **1–5 minutes**):
   ```bash
   curl -fsS -X POST "https://your-domain.example/api/cron/search-sync" \
     -H "Authorization: Bearer $CRON_SECRET"
   ```
   Drains pending `search_outbox` events using a MongoDB `cron_locks` distributed lease lock and returns queue depth & sync lag (`oldestPendingAgeMs`).
2. **Safety Check-In Evaluator** (every **5 minutes**):
   ```bash
   curl -fsS -X POST "https://your-domain.example/api/cron/safety-checkins" \
     -H "Authorization: Bearer $CRON_SECRET"
   ```

---

## 6. Health Monitoring

- **Liveness**: `GET /api/health`
- **Database Readiness**: `GET /api/health/db`
  - Executes `pingMongo()`, `pingRedis()`, and `pingElasticsearch()` in parallel.
  - Reports per-service `status`, `connectionReused`, `coldConnectMs`, and warm `latencyMs` without exposing credentials or internal hostnames.
  - Returns HTTP `200` when MongoDB is connected (`connected` or `degraded` if optional services are down) and `503` if MongoDB is unreachable.

---

## 7. First-Time Initialization, Backup & Rollback

### Initial Setup
```bash
npm run db:check
npm run db:mongo:indexes
npm run db:elasticsearch:init
npm run search:reindex
npm run redis:reconcile
```

### Backup
- **MongoDB Atlas**: Enable continuous cloud backups / automated snapshots on your Atlas cluster (authoritative source of truth).
- **Redis & Elasticsearch**: Both are derived/ephemeral layers rebuildable from MongoDB at any time via `npm run redis:reconcile` and `npm run search:reindex`.

### Instant Rollback (Zero Data Loss)
1. To disable Redis or Elasticsearch immediately without code changes, set `REDIS_ENABLED=false` and/or `ELASTICSEARCH_ENABLED=false` in your environment variables and restart/redeploy.
2. All reads, sessions, unread badges, and searches automatically fall back to MongoDB.
