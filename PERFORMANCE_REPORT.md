# Travally Performance Investigation & Optimization Report

## 1. Executive Summary

Travally's three-database architecture (**MongoDB** primary + **Redis** cache/live state + **Elasticsearch** search/discovery) is fully implemented, hardened, and verified on production builds (`npm run build` / `npm run start`).

- **Average Endpoint Warm p50 (10-route authenticated workload)**:
  - **Config A (MongoDB only)**: **224.1 ms**
  - **Config D (MongoDB + Redis + Elasticsearch)**: **162.5 ms** (**27.5% faster** on average, and up to **46% faster** on `/api/auth/me` and **37% faster** on `/`)
- **Browser Page Load (Headless Chrome CDP on Config D)**:
  - Warm **TTFB**: **99–149 ms** across Home, Profile, Discover, Activity, Travel, and Chats.
  - Warm **First Contentful Paint (FCP)**: **168–280 ms**.
  - Warm **Full Load Event**: **204–341 ms**.
  - **Cumulative Layout Shift (CLS)**: **0** across all tested pages.

---

## 2. Final 4-Configuration Production Matrix (`scripts/bench-app-matrix.mjs`)

Measured against `npm run start` with an authenticated session on an active user (non-empty `2,538 B` chat list and `2,430 B` activity search results):

| Endpoint (Warm p50) | Payload | A: Mongo Only | B: Mongo + Redis | C: Mongo + ES | D: All Three |
|---|---:|---:|---:|---:|---:|
| `/api/health/db` | 543–545 B | 66 ms | 67 ms | 201 ms | 195 ms |
| `/api/auth/me` | 336 B | 129 ms | 72 ms | 126 ms | **70 ms** |
| `/` (Home) | 52,593 B | 198 ms | 133 ms | 202 ms | **125 ms** |
| `/profile/[id]` | 58,591–58,599 B | 204 ms | 168 ms | 171 ms | **159 ms** |
| `/activities/[id]` | 40,340 B | 202 ms | 130 ms | 200 ms | **123 ms** |
| `/travel/[id]` | 40,336 B | 206 ms | **125 ms** | 172 ms | 131 ms |
| `/discover` | 47,097 B | 188 ms | **122 ms** | 187 ms | **124 ms** |
| `/api/chats` | 2,538 B | 135 ms | 127 ms | **120 ms** | 132 ms |
| `/api/badges` | 71 B | 131 ms | **114 ms** | 143 ms | 125 ms |
| `/api/search?q=coffee` | 392 / 802 B | 409 ms | 657 ms | 202 ms | **184 ms** |
| `/api/activities?search=coffee` | 2,430 B | 439 ms | **429 ms** | 456 ms | 452 ms |

---

## 3. Browser Performance Validation (`scripts/bench-browser.mjs`)

Measured with headless Google Chrome via Chrome DevTools Protocol against `next start` (authenticated session, `Config D`):

| Page | Cold TTFB / FCP / Load | Warm TTFB / FCP / Load | CLS | Cold JS / Img / Total | Warm JS / Img / Total |
|---|---|---|---:|---|---|
| `/` (Home) | 2775 / 3076 / 3182 ms | **110 / 216 / 266 ms** | 0 | 402 / 675 / 1222 KB | 0 / 27 / 64 KB |
| `/profile/[id]` | 145 / 232 / 728 ms | **99 / 168 / 265 ms** | 0 | 351 / 469 / 944 KB | 0 / 0 / 30 KB |
| `/discover` | 148 / 256 / 403 ms | **149 / 260 / 298 ms** | 0 | 343 / 413 / 877 KB | 0 / 0 / 26 KB |
| `/activities/[id]` | 203 / 228 / 330 ms | **141 / 220 / 341 ms** | 0 | 364 / 340 / 830 KB | 0 / 0 / 32 KB |
| `/travel/[id]` | 138 / 288 / 350 ms | **134 / 280 / 204 ms** | 0 | 364 / 340 / 914 KB | 0 / 0 / 33 KB |
| `/chats` | 135 / 288 / 318 ms | **143 / 240 / 309 ms** | 0 | 343 / 424 / 894 KB | 0 / 0 / 30 KB |

*Note: Headless Chrome `PerformanceObserver` buffered LCP entries were `null` without user interaction; FCP and full `loadEventEnd` bound visual completion.*

---

## 4. Three-Database Micro-Benchmarks (`npm run perf:benchmark`)

| Service & Operation | Cold Connect | p50 | p95 | p99 |
|---|---:|---:|---:|---:|
| **MongoDB** ping / indexed queries | 857 ms | **56.6–60.9 ms** | 73.8–234.1 ms | 74.0–779.2 ms |
| **Redis** PING / GET / SET / Hash | 282 ms | **49.1–53.7 ms** | 60.8–176.4 ms | 64.5–898.6 ms |
| **Elasticsearch** search (`Activity`, `Profile`, `TravelPlan`) | 358 ms | **64.5–76.8 ms** | 75.1–183.5 ms | 78.4–351.4 ms |

---

## 5. Cache Correctness, Security & Scalability Limitations

- **Stale Cache Repopulation Guard**: `CacheService.getOrSet()` tracks per-key and pattern invalidation epochs (`keyInvalidationEpoch`, `globalPatternEpoch`). If `del()` or `delPattern()` occurs while an in-flight `fetcher()` is executing, the stale result is not written back to Redis.
- **Serverless Write Reliability**: `CacheService.getOrSet()` and `auth.ts` use bounded awaits (`120–150 ms`) so serverless runtimes complete Redis cache writes reliably without hanging.
- **Elasticsearch Privacy**: `SearchService.searchUsers()` performs an authoritative MongoDB `Profile.findMany({ discoveryVisible: true })` check on returned ES user IDs so recently hidden or deleted users cannot leak during outbox sync windows.
- **Scalability Limitation**: The live database contains **14 users, 8 activities, and 4 travel plans**. No separate no-cost staging cluster was available to seed 100 / 1,000 / 10,000 synthetic users without polluting live data; scalability testing at those tiers remains a pending staging task.

---

## 6. Validation & Security Advisories

- **TypeScript (`npx tsc --noEmit`)**: Passed (`0` errors).
- **ESLint (`npm run lint`)**: Passed (`0` errors).
- **Production Build (`npm run build`)**: Passed (all 29 routes compiled).
- **Safety Unit Tests (`npm run test:safety:unit`)**: Passed (`24/24`).
- **Integration & Media Tests (`scripts/test-integrations.mjs`)**: Redis (`3/3`) & Elasticsearch (`5/5`) passed; `0` Base64 `data:` images in existing records.
- **Cache Race, Lock & Privacy Tests (`scripts/test-cache-security.mjs`)**: Passed (`3/3`).
- **Next.js `14.2.15` Security Advisories (`npm audit`)**: `14.2.15` is affected by critical/high CVEs including `GHSA-f82v-jwr5-mffw` (CVE-2025-29927 middleware bypass, fixed in `14.2.25+`), `GHSA-5j59-xgg2-r9c4` (RSC DoS, fixed in `14.2.35`), and newer advisories affecting `<=15.5.28` (`GHSA-p293-qw3h-jr36`, `GHSA-2xp9-vwfh-vxw4`, `GHSA-2464-fhr4-w9xw`, `GHSA-p3m5-59mp-jv5r`), which are fully patched in **Next.js `16.4.6`** (major upgrade requiring approval).
