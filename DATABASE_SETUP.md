# Travally Database Setup Guide (MongoDB + Redis + Elasticsearch)

## 1. Architecture Overview

Travally uses three database technologies, each with a clear responsibility:

- **MongoDB (Primary Source of Truth)**: Stores all permanent application records (users, profiles, activities, travel plans, join requests, participants, conversations, messages, community posts, notifications, blocks, reports, safety sessions, and search outbox).
- **Redis (Caching & Live State)**: Stores login session caches, single-active-session version tokens, profile/activity/travel/feed caches, chat list metadata, per-conversation unread badge counters, online presence, typing indicators, and sliding-window rate limits.
- **Elasticsearch (Search & Discovery)**: Stores searchable representations of users, activities, and travel plans for full-text, fuzzy, tag/interest, budget, date, and geospatial radius queries plus autocomplete.

## 2. Environment Variables

Leave `REDIS_URL`, `ELASTICSEARCH_URL`, and `ELASTICSEARCH_API_KEY` empty until your accounts are provisioned. Keep `REDIS_ENABLED=false` and `ELASTICSEARCH_ENABLED=false` while operating on MongoDB alone.

```dotenv
REDIS_URL=
ELASTICSEARCH_URL=
ELASTICSEARCH_API_KEY=
ELASTICSEARCH_INDEX_PREFIX=travally

REDIS_ENABLED=false
ELASTICSEARCH_ENABLED=false
```

### Required Credentials When Enabling Services

1. **Redis Cloud (or any Redis 6/7+ TLS provider)**:
   - `REDIS_URL`: `rediss://default:<password>@<host>:<port>`
   - Set `REDIS_ENABLED=true`
2. **Elasticsearch (Elastic Cloud / Serverless / Self-hosted)**:
   - `ELASTICSEARCH_URL`: `https://<cluster-endpoint>:443`
   - `ELASTICSEARCH_API_KEY`: Base64-encoded Elasticsearch API key with read/write/index privileges on `travally-*`
   - `ELASTICSEARCH_INDEX_PREFIX`: `travally` (or environment-specific prefix)
   - Set `ELASTICSEARCH_ENABLED=true`

## 3. Initialization & Maintenance Commands

```bash
# 1. Verify connectivity for MongoDB, Redis, and Elasticsearch
npm run db:check
npm run db:redis:check
npm run db:elasticsearch:check

# 2. Inspect and apply idempotent MongoDB indexes (safe for production, never drops indexes)
npm run db:mongo:inspect
npm run db:mongo:indexes

# 3. Initialize Elasticsearch indexes & aliases (requires ELASTICSEARCH_URL)
npm run db:elasticsearch:init

# 4. Bulk index existing MongoDB records into Elasticsearch (non-destructive)
npm run search:reindex

# 5. Process pending MongoDB -> Elasticsearch outbox sync events
npm run search:sync

# 6. Reconcile Redis unread badge counters from MongoDB
npm run redis:reconcile

# 7. Run MongoDB performance & explain("executionStats") benchmark
npm run perf:benchmark
```

## 4. Synchronization Worker

Writes to `Profile`, `Activity`, and `TravelPlan` enqueue a durable event in MongoDB's `search_outbox` collection and attempt immediate asynchronous sync to Elasticsearch. Creating `/api/cron/search-sync` does **not** schedule it automatically — configure your hosting provider's cron/scheduler (or GitHub Actions) to call `POST /api/cron/search-sync` with `Authorization: Bearer $CRON_SECRET` every 1–5 minutes (see [DEPLOYMENT.md](./DEPLOYMENT.md)).

## 5. Rollback Procedure

To immediately disable Redis or Elasticsearch without data loss:
1. Set `REDIS_ENABLED=false` and/or `ELASTICSEARCH_ENABLED=false` in `.env` (or Netlify/hosting environment variables).
2. Restart/redeploy the application. All reads and searches automatically fall back to MongoDB.
