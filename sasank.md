# Travally — Fast & Reliable Application Layer Architecture Plan (`sasank.md`)

## 1. Why Data Fetching Is Currently Slow

A single lightweight `db.user.count()` check on `/api/health/db` measures **~74 ms** to MongoDB, so sequential roundtrips, large payloads, and repeated scans compound quickly:

1. **Client-Side Waterfalls:**
   - Pages like `/profile/[id]` (`src/app/profile/[id]/page.tsx`) and `/activities/[id]` (`src/app/activities/[id]/page.tsx`) are `"use client"` pages with no server-passed initial data.
   - `RootLayout` runs `getCurrentUser()` on the server first -> browser downloads/hydrates JS -> `useEffect` fetches `/api/profile/[id]` (which runs 3 sequential DB queries: `getCurrentUser()`, `db.block.findFirst()`, and `db.user.findUnique()` including unused `activitiesOrganized` and `travelPlansOrganized`) -> only *after* that mounts `UserProfileTabs` / `UserInstantsSection` and triggers a second waterfall fetch to `/api/home/instants?userId=...`.
2. **Full-Table User Scans in `/api/home/instants`:**
   - When `cachedPrismaUsers` (60s TTL) is cold or expired in `src/app/api/home/instants/route.ts`, it queries **all users and their `avatarUrl`** (`dbPrisma.user.findMany`) before querying `community_posts`, even when `?userId=...` is passed for a single profile.
3. **N+1 Queries in `/api/chats`:**
   - `src/app/api/chats/route.ts` fetches group chats, then loads `Conversation` docs from raw MongoDB, and loops over every direct chat (`directDocs.map(...)`) firing **2 separate DB queries per DM** (`db.user.findUnique` + `Message.find`), plus a 2-second in-memory cache TTL.
4. **Full-History Unread Scans in `/api/badges`:**
   - `useBadges()` polls every 12 seconds (`src/hooks/useBadges.ts`). In `src/app/api/badges/route.ts`, it fetches all non-self messages across all user conversations and loops `JSON.parse(msg.readBy)` in JavaScript.
5. **Large Uncompressed Base64 Images in MongoDB Documents:**
   - Profile avatars (`src/app/profile/page.tsx`) and post images (`src/components/home/HomeClient.tsx`, `src/components/home/UserInstantsSection.tsx`) store raw `FileReader.readAsDataURL()` Base64 strings directly inside DB documents (up to 5 MB for posts), inflating JSON payloads across APIs.
6. **Dual MongoDB Connection Pools & Short In-Memory Caches:**
   - Separate pools for Prisma (`src/lib/db.ts`) and raw `MongoClient` (`src/lib/mongo.ts`), short 2s–5s in-memory `Map` caches (which do not share across serverless instances), and on-demand compilation when running `next dev`.

---

## 2. Filtered Action Plan (Given Future Migration)

Target architecture: **Redis** (login/sessions/presence/counters) + **Elasticsearch** (search/matching) + **Cassandra** (chat/streams) + **PostgreSQL / Supabase** (core relational data & media storage).

### Skip for Now (Would Be Discarded During Migration)
- **Raw MongoDB index tuning** (`community_posts`, `Conversation`, `Message`) and **rewriting `/api/chats` with complex MongoDB aggregation pipelines** — chat timelines will move to Cassandra (partitioned by `conversation_id` + `created_at DESC`).
- **Deeply reworking Mongo-coupled in-memory `Map` caches** (`sessionCache` in `src/lib/auth.ts`, 2s API `Map` caches) — sessions, active-session validation, presence, and unread counts will live in Redis.

### Do Right Now (Database-Agnostic & Carries Forward 100%)
1. **Eliminate UI & API Waterfalls:**
   - Convert `/profile/[id]`, `/activities/[id]`, and `/travel/[id]` to **parallel Server Component loading** (matching `src/app/discover/page.tsx`) + client SWR caching so returning to profiles/cards is instant (`0 ms`).
   - Run profile + posts fetching in parallel instead of waiting sequentially for `UserInstantsSection` to mount.
   - Fix `GET /api/home/instants` so `?userId=...` queries only that user (not `dbPrisma.user.findMany`), and remove unused `activitiesOrganized` / `travelPlansOrganized` includes from `GET /api/profile/[id]`.
2. **Compress & Decouple Media from Database Documents:**
   - Compress/resize image uploads on `<canvas>` before saving right now, and move media to object storage/CDN (such as **Supabase Storage**, S3, or Cloudinary) so only short HTTPS URLs are stored in PostgreSQL, Cassandra, or Elasticsearch.
3. **Keep Clean Domain Service Boundaries (`src/server/services/`):**
   - Keep route handlers thin and isolate data access behind service modules (like `src/server/services/chatService.ts` and `AuthService` in `src/lib/auth.ts`) so each datastore can be swapped independently without changing React UI components.
4. **Bound Unread Badge Scans (`/api/badges`):**
   - Stop parsing `readBy` across full historical message lists every 12 seconds; prepare lightweight per-conversation unread tracking ready to move straight into Redis.

---

## 3. PostgreSQL vs. Supabase: Which Is Faster & How to Use Both

- **Relationship:** **Supabase runs PostgreSQL underneath.** It is **Managed PostgreSQL + a platform layer** (PostgREST HTTP API, GoTrue Auth, Realtime WebSockets, Edge Functions, and S3-backed File Storage).
- **Which Is Faster?**
  - **Direct PostgreSQL** (via Prisma, Drizzle, or `pg` connection pooling from Next.js server routes/SSR — including connecting directly to Supabase's pooled Postgres URL) is **faster for backend queries & page loads**, because queries talk to PostgreSQL over pooled TCP without passing through Supabase's HTTP/PostgREST gateway and per-request Row-Level Security (RLS) evaluation.
  - **Supabase Platform Services** are **faster to build & scale** for **CDN-backed media uploads (Supabase Storage)** and **live browser WebSockets (Supabase Realtime)** without maintaining separate S3 buckets or socket servers.
- **Best Approach:** Host PostgreSQL on **Supabase** (or standalone RDS/Neon/Cloud SQL) and connect via **direct pooled Postgres (Prisma/SQL)** from your Next.js backend for maximum speed, while using **Supabase Storage** for media/avatars (and **Supabase Realtime** if desired for live UI updates).

---

## 4. Database & Service Responsibility Matrix for Travally

| Technology | Exact Purpose in Travally | Models / Features Handled | Why This Database Fits Best |
| :--- | :--- | :--- | :--- |
| **PostgreSQL** *(direct pooled connection, standalone or inside Supabase)* | Core relational & transactional source of truth | `User`, `Profile`, `Activity`, `TravelPlan`, `JoinRequest`, `Participant`, `Block`, `Report`, `SafetySession`, `SafetyCheckIn`, `SafetyIncident`, `NewsletterSubscriber` | Requires **ACID transactions, foreign keys, and strong consistency** — e.g., accepting a `JoinRequest` while atomically updating `currentAcceptedCount` without exceeding `groupSizeMax`, and enforcing `Block` rules. |
| **Cassandra** | High-volume chat timelines & append-only streams | 1-on-1 & Group `Message` history, `Conversation` message partitions, live location breadcrumbs, high-scale activity/trip telemetry logs | Designed for massive write throughput and fast chronological reads (`PARTITION KEY (conversation_id)` + `CLUSTERING ORDER BY (created_at DESC)`). *Note: Keep Trip/Activity booking capacity & join requests in PostgreSQL, since Cassandra lacks cross-table ACID transactions and joins.* |
| **Redis** | Ultra-fast auth sessions, live state & caching | Login sessions (`activeSessionToken`), JWT/session invalidation, online presence & last-seen, typing indicators, unread badge counts (`/api/badges`), API response cache, rate limiting | Sub-millisecond (`< 1 ms`) key-value reads eliminate DB roundtrips in `getCurrentUser()` and stop repeated 12s polling scans. |
| **Elasticsearch** | Full-text search, tag matching & geo discovery | Discover search (`destination`, `title`, `description`, `locationName`), filter facets (`travelStyle`, `category`, budget, dates, `interests`), `geo_distance` nearby activities/clues | Built for fast fuzzy search, multi-facet filtering, relevance scoring, and geospatial radius queries without overloading PostgreSQL. |
| **Supabase Storage** *(or AWS S3 / Cloudinary)* | Binary media & file hosting | Profile avatars (`avatarUrl`), activity/trip cover photos, community post images, voice notes, verification documents | Stores only short CDN URLs in PostgreSQL/Cassandra instead of multi-MB Base64 strings, cutting API JSON payload sizes by **90%+**. |

---

## 5. Recommended Migration Order

1. **Step 1 (Immediate):** Fix client waterfalls (`/profile/[id]`, `/api/home/instants`), compress/offload Base64 images, and isolate DB calls inside `src/server/services/`.
2. **Step 2 (Auth & Speed):** Move `activeSessionToken`, session lookup, presence, and unread badge counters to **Redis**.
3. **Step 3 (Core DB & Storage):** Migrate core Prisma models from MongoDB to **PostgreSQL** (with **Supabase Storage** for images/voice notes).
4. **Step 4 (Search):** Index `Activity`, `TravelPlan`, and `Profile` writes into **Elasticsearch** for Discover & geospatial search.
5. **Step 5 (Chat & Streams):** Move high-volume `Message` timelines and live location logs to **Cassandra**.
