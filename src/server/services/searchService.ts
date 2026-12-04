import crypto from "crypto";
import db from "@/lib/db";
import { getElasticsearchClient, getEsIndexNames } from "@/lib/elasticsearch";
import { CacheService } from "./cacheService";
import { REDIS_KEYS } from "@/lib/redis";
import { getRequestPerf } from "@/lib/perf";

export interface ActivitySearchParams {
  search?: string | null;
  category?: string | null;
  status?: string | null;
  organizerId?: string | null;
  blockedUserIds?: string[];
  lat?: number | null;
  lon?: number | null;
  radiusKm?: number | null;
  limit?: number;
}

export interface TravelSearchParams {
  search?: string | null;
  destination?: string | null;
  style?: string | null;
  status?: string | null;
  organizerId?: string | null;
  blockedUserIds?: string[];
  budgetMax?: number | null;
  lat?: number | null;
  lon?: number | null;
  radiusKm?: number | null;
  limit?: number;
}

export interface UserSearchParams {
  query: string;
  city?: string | null;
  blockedUserIds?: string[];
  limit?: number;
}

function hashParams(obj: unknown): string {
  return crypto.createHash("sha1").update(JSON.stringify(obj)).digest("hex").slice(0, 16);
}

export const SearchService = {
  /**
   * Searches activity IDs via Elasticsearch (with fuzzy matching, multi-field scoring, and geo_distance).
   * Returns null if Elasticsearch is disabled or unavailable so callers fall back to MongoDB.
   */
  async searchActivityIds(params: ActivitySearchParams): Promise<string[] | null> {
    const client = getElasticsearchClient();
    if (!client) return null;

    const perf = getRequestPerf();
    const cacheKey = REDIS_KEYS.searchCache("act_ids", hashParams(params));
    const cached = await CacheService.get<string[]>(cacheKey);
    if (cached) return cached;

    const esStart = performance.now();
    try {
      const { activitiesAlias } = getEsIndexNames();
      const must: any[] = [];
      const filter: any[] = [];
      const mustNot: any[] = [];

      if (params.status && params.status !== "ALL") {
        filter.push({ term: { status: params.status } });
      }
      if (params.category && params.category !== "ALL") {
        filter.push({ term: { category: params.category.toUpperCase().replace(/\s+/g, "_") } });
      }
      if (params.organizerId) {
        filter.push({ term: { organizerId: params.organizerId } });
      } else {
        filter.push({
          range: { date: { gte: new Date(Date.now() - 24 * 3600 * 1000).toISOString() } },
        });
      }
      if (params.blockedUserIds && params.blockedUserIds.length > 0) {
        mustNot.push({ terms: { organizerId: params.blockedUserIds } });
      }
      if (params.lat != null && params.lon != null && params.radiusKm) {
        filter.push({
          geo_distance: {
            distance: `${params.radiusKm}km`,
            location: { lat: params.lat, lon: params.lon },
          },
        });
      }

      if (params.search && params.search.trim()) {
        must.push({
          multi_match: {
            query: params.search.trim(),
            fields: ["title^3", "locationName^2", "meetingPointVenue^1.5", "description"],
            fuzziness: "AUTO",
            prefix_length: 1,
          },
        });
      }

      const res = await client.search({
        index: activitiesAlias,
        size: params.limit || 50,
        _source: false,
        query: {
          bool: {
            must: must.length > 0 ? must : [{ match_all: {} }],
            filter,
            must_not: mustNot,
          },
        },
      });
      perf.esQueries++;
      perf.esMs += performance.now() - esStart;

      const ids = (res.hits.hits || []).map((h) => h._id).filter((id): id is string => Boolean(id));
      CacheService.set(cacheKey, ids, 30).catch(() => {});
      return ids;
    } catch (err) {
      perf.esMs += performance.now() - esStart;
      console.warn("[SearchService] ES activity search failed, falling back to MongoDB:", err);
      return null;
    }
  },

  /**
   * Searches travel plan IDs via Elasticsearch.
   */
  async searchTravelPlanIds(params: TravelSearchParams): Promise<string[] | null> {
    const client = getElasticsearchClient();
    if (!client) return null;

    const perf = getRequestPerf();
    const cacheKey = REDIS_KEYS.searchCache("trip_ids", hashParams(params));
    const cached = await CacheService.get<string[]>(cacheKey);
    if (cached) return cached;

    const esStart = performance.now();
    try {
      const { travelPlansAlias } = getEsIndexNames();
      const must: any[] = [];
      const filter: any[] = [];
      const mustNot: any[] = [];

      if (params.status && params.status !== "ALL") {
        filter.push({ term: { status: params.status } });
      }
      if (params.style && params.style !== "ALL") {
        filter.push({ term: { travelStyle: params.style.toUpperCase() } });
      }
      if (params.organizerId) {
        filter.push({ term: { organizerId: params.organizerId } });
      } else {
        filter.push({
          range: { endDate: { gte: new Date(Date.now() - 24 * 3600 * 1000).toISOString() } },
        });
      }
      if (params.budgetMax != null) {
        filter.push({ range: { budgetMin: { lte: params.budgetMax } } });
      }
      if (params.blockedUserIds && params.blockedUserIds.length > 0) {
        mustNot.push({ terms: { organizerId: params.blockedUserIds } });
      }
      if (params.lat != null && params.lon != null && params.radiusKm) {
        filter.push({
          geo_distance: {
            distance: `${params.radiusKm}km`,
            location: { lat: params.lat, lon: params.lon },
          },
        });
      }

      if (params.destination && params.destination.trim()) {
        must.push({
          match: {
            destination: {
              query: params.destination.trim(),
              fuzziness: "AUTO",
            },
          },
        });
      }

      if (params.search && params.search.trim()) {
        must.push({
          multi_match: {
            query: params.search.trim(),
            fields: ["destination^3", "departureCity^2", "plannedAttractions^1.5", "interests"],
            fuzziness: "AUTO",
            prefix_length: 1,
          },
        });
      }

      const res = await client.search({
        index: travelPlansAlias,
        size: params.limit || 50,
        _source: false,
        query: {
          bool: {
            must: must.length > 0 ? must : [{ match_all: {} }],
            filter,
            must_not: mustNot,
          },
        },
      });
      perf.esQueries++;
      perf.esMs += performance.now() - esStart;

      const ids = (res.hits.hits || []).map((h) => h._id).filter((id): id is string => Boolean(id));
      CacheService.set(cacheKey, ids, 30).catch(() => {});
      return ids;
    } catch (err) {
      perf.esMs += performance.now() - esStart;
      console.warn("[SearchService] ES travel search failed, falling back to MongoDB:", err);
      return null;
    }
  },

  /**
   * Searches visible users/profiles via Elasticsearch (returning non-sensitive _source directly)
   * with bounded MongoDB fallback.
   */
  async searchUsers(params: UserSearchParams) {
    const q = params.query.trim();
    if (!q) return [];
    const limit = Math.min(params.limit || 20, 50);
    const blockedSet = new Set(params.blockedUserIds || []);
    const perf = getRequestPerf();

    const client = getElasticsearchClient();
    if (client) {
      const esStart = performance.now();
      try {
        const { usersAlias } = getEsIndexNames();
        const filter: any[] = [{ term: { discoveryVisible: true } }];
        if (params.city) {
          filter.push({ match: { city: params.city } });
        }
        const mustNot: any[] =
          blockedSet.size > 0 ? [{ terms: { userId: Array.from(blockedSet) } }] : [];

        const res = await client.search({
          index: usersAlias,
          size: limit,
          _source: ["userId", "displayName", "city", "bio", "interests", "isVerified", "discoveryVisible"],
          query: {
            bool: {
              must: [
                {
                  multi_match: {
                    query: q,
                    fields: ["displayName^3", "city^2", "interests^2", "bio"],
                    fuzziness: "AUTO",
                  },
                },
              ],
              filter,
              must_not: mustNot,
            },
          },
        });
        perf.esQueries++;
        perf.esMs += performance.now() - esStart;

        const rawHits = (res.hits.hits || [])
          .map((h: any) => h._source)
          .filter((s: any) => s && s.userId && !blockedSet.has(s.userId) && s.discoveryVisible !== false);

        if (rawHits.length === 0) return [];

        // Authoritative MongoDB visibility check so recently hidden/deleted users never leak
        const mongoCheckStart = performance.now();
        const visibleProfiles = await db.profile.findMany({
          where: {
            userId: { in: rawHits.map((s: any) => s.userId) },
            discoveryVisible: true,
          },
          select: { userId: true },
        });
        perf.mongoQueries++;
        perf.mongoMs += performance.now() - mongoCheckStart;
        const visibleSet = new Set(visibleProfiles.map((p) => p.userId));

        return rawHits
          .filter((s: any) => visibleSet.has(s.userId))
          .map((s: any) => ({
            id: s.userId,
            profile: {
              userId: s.userId,
              displayName: s.displayName,
              city: s.city || null,
              bio: s.bio || null,
              interests: Array.isArray(s.interests) ? JSON.stringify(s.interests) : "[]",
              isVerified: Boolean(s.isVerified),
              discoveryVisible: true,
            },
          }));
      } catch (err) {
        perf.esMs += performance.now() - esStart;
        console.warn("[SearchService] ES user search failed, falling back to MongoDB:", err);
      }
    }

    const mongoStart = performance.now();
    const profiles = await db.profile.findMany({
      where: {
        discoveryVisible: true,
        userId: blockedSet.size > 0 ? { notIn: Array.from(blockedSet) } : undefined,
        OR: [
          { displayName: { contains: q, mode: "insensitive" } },
          { city: { contains: q, mode: "insensitive" } },
          { interests: { contains: q, mode: "insensitive" } },
        ],
      },
      select: {
        userId: true,
        displayName: true,
        avatarUrl: true,
        city: true,
        bio: true,
        interests: true,
        isVerified: true,
        verificationStatus: true,
        discoveryVisible: true,
      },
      take: limit,
    });
    perf.mongoQueries++;
    perf.mongoMs += performance.now() - mongoStart;

    return profiles.map((p) => ({
      id: p.userId,
      profile: p,
    }));
  },

  /**
   * Unified search + autocomplete using a SINGLE Elasticsearch _msearch request
   * instead of 4 separate HTTP calls.
   */
  async searchAll(query: string, blockedUserIds: string[] = [], city?: string | null) {
    const q = query.trim();
    if (q.length < 2) return { activities: [], destinations: [], users: [] };

    const perf = getRequestPerf();
    const cacheKey = REDIS_KEYS.searchCache("all", hashParams({ q, blockedUserIds, city }));
    const { data } = await CacheService.getOrSet(cacheKey, 30, async () => {
      const client = getElasticsearchClient();
      if (client) {
        const esStart = performance.now();
        try {
          const names = getEsIndexNames();
          const mustNot = blockedUserIds.length > 0 ? [{ terms: { organizerId: blockedUserIds } }] : [];
          const userMustNot = blockedUserIds.length > 0 ? [{ terms: { userId: blockedUserIds } }] : [];
          const userFilter: any[] = [{ term: { discoveryVisible: true } }];
          if (city) userFilter.push({ match: { city } });

          const msearchRes = await client.msearch({
            searches: [
              { index: names.activitiesAlias },
              {
                size: 5,
                _source: ["activityId", "title", "locationName", "category"],
                query: {
                  bool: {
                    must: [{ multi_match: { query: q, type: "bool_prefix", fields: ["title.suggest", "locationName.suggest"] } }],
                    filter: [{ term: { status: "OPEN" } }],
                    must_not: mustNot,
                  },
                },
              },
              { index: names.travelPlansAlias },
              {
                size: 5,
                _source: ["travelPlanId", "destination", "departureCity", "travelStyle"],
                query: {
                  bool: {
                    must: [{ multi_match: { query: q, type: "bool_prefix", fields: ["destination.suggest"] } }],
                    filter: [{ term: { status: "OPEN" } }],
                    must_not: mustNot,
                  },
                },
              },
              { index: names.usersAlias },
              {
                size: 10,
                _source: ["userId", "displayName", "city", "bio", "interests", "isVerified", "discoveryVisible"],
                query: {
                  bool: {
                    must: [
                      {
                        multi_match: {
                          query: q,
                          fields: ["displayName^3", "city^2", "interests^2", "bio"],
                          fuzziness: "AUTO",
                        },
                      },
                    ],
                    filter: userFilter,
                    must_not: userMustNot,
                  },
                },
              },
            ],
          });
          perf.esQueries++;
          perf.esMs += performance.now() - esStart;

          const [actResp, tripResp, userResp] = msearchRes.responses as any[];
          return {
            activities: (actResp?.hits?.hits || []).map((h: any) => h._source),
            destinations: (tripResp?.hits?.hits || []).map((h: any) => h._source),
            users: (userResp?.hits?.hits || []).map((h: any) => {
              const s = h._source;
              return {
                id: s.userId,
                userId: s.userId,
                displayName: s.displayName,
                city: s.city || null,
                isVerified: Boolean(s.isVerified),
              };
            }),
          };
        } catch (err) {
          perf.esMs += performance.now() - esStart;
          console.warn("[SearchService] ES _msearch failed, falling back to MongoDB:", err);
        }
      }

      const mongoStart = performance.now();
      const [acts, trips, profs] = await Promise.all([
        db.activity.findMany({
          where: {
            status: "OPEN",
            organizerId: blockedUserIds.length > 0 ? { notIn: blockedUserIds } : undefined,
            title: { contains: q, mode: "insensitive" },
          },
          select: { id: true, title: true, locationName: true, category: true },
          take: 5,
        }),
        db.travelPlan.findMany({
          where: {
            status: "OPEN",
            organizerId: blockedUserIds.length > 0 ? { notIn: blockedUserIds } : undefined,
            destination: { contains: q, mode: "insensitive" },
          },
          select: { id: true, destination: true, departureCity: true, travelStyle: true },
          take: 5,
        }),
        db.profile.findMany({
          where: {
            discoveryVisible: true,
            userId: blockedUserIds.length > 0 ? { notIn: blockedUserIds } : undefined,
            displayName: { contains: q, mode: "insensitive" },
          },
          select: { userId: true, displayName: true, city: true, isVerified: true },
          take: 10,
        }),
      ]);
      perf.mongoQueries += 3;
      perf.mongoMs += performance.now() - mongoStart;

      return {
        activities: acts.map((a) => ({ activityId: a.id, title: a.title, locationName: a.locationName, category: a.category })),
        destinations: trips.map((t) => ({ travelPlanId: t.id, destination: t.destination, departureCity: t.departureCity, travelStyle: t.travelStyle })),
        users: profs.map((p) => ({ id: p.userId, userId: p.userId, displayName: p.displayName, city: p.city, isVerified: p.isVerified })),
      };
    });

    return data;
  },

  async autocomplete(query: string, blockedUserIds: string[] = []) {
    return this.searchAll(query, blockedUserIds);
  },
};
