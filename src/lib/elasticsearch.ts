import { Client } from "@elastic/elasticsearch";
import { env, isElasticsearchConfigured } from "./env";

declare global {
  var _travallyEsClient: Client | undefined;
  var _travallyEsConnected: boolean | undefined;
}

export function getEsIndexNames() {
  const prefix = env.elasticsearchIndexPrefix || "travally";
  return {
    users: `${prefix}-users-v1`,
    usersAlias: `${prefix}-users`,
    activities: `${prefix}-activities-v1`,
    activitiesAlias: `${prefix}-activities`,
    travelPlans: `${prefix}-travel-plans-v1`,
    travelPlansAlias: `${prefix}-travel-plans`,
  };
}

/**
 * Returns the shared Elasticsearch client if ELASTICSEARCH_ENABLED=true and ELASTICSEARCH_URL is set.
 * Returns null when disabled or unconfigured.
 */
export function getElasticsearchClient(): Client | null {
  if (!isElasticsearchConfigured()) {
    return null;
  }

  if (!global._travallyEsClient) {
    const config: any = {
      node: env.elasticsearchUrl,
      requestTimeout: 5000,
      maxRetries: 2,
      sniffOnStart: false,
    };

    if (env.elasticsearchApiKey) {
      config.auth = { apiKey: env.elasticsearchApiKey };
    }

    global._travallyEsClient = new Client(config);
  }

  return global._travallyEsClient;
}

export async function pingElasticsearch(): Promise<{
  enabled: boolean;
  configured: boolean;
  ok: boolean;
  connectionReused: boolean;
  coldConnectMs: number;
  latencyMs: number;
  error?: string;
}> {
  if (!env.elasticsearchEnabled) {
    return {
      enabled: false,
      configured: Boolean(env.elasticsearchUrl),
      ok: true,
      connectionReused: false,
      coldConnectMs: 0,
      latencyMs: 0,
    };
  }
  if (!env.elasticsearchUrl) {
    return {
      enabled: true,
      configured: false,
      ok: false,
      connectionReused: false,
      coldConnectMs: 0,
      latencyMs: 0,
      error: "ELASTICSEARCH_URL is not configured",
    };
  }

  const client = getElasticsearchClient();
  if (!client) {
    return {
      enabled: true,
      configured: false,
      ok: false,
      connectionReused: false,
      coldConnectMs: 0,
      latencyMs: 0,
      error: "Elasticsearch client unavailable",
    };
  }

  const wasConnected = Boolean(global._travallyEsConnected);
  const start = Date.now();
  try {
    const alive = await client.ping({}, { requestTimeout: 3000 });
    const elapsed = Date.now() - start;
    global._travallyEsConnected = Boolean(alive);
    return {
      enabled: true,
      configured: true,
      ok: Boolean(alive),
      connectionReused: wasConnected,
      coldConnectMs: wasConnected ? 0 : elapsed,
      latencyMs: wasConnected ? elapsed : 0,
    };
  } catch (err: any) {
    return {
      enabled: true,
      configured: true,
      ok: false,
      connectionReused: wasConnected,
      coldConnectMs: wasConnected ? 0 : Date.now() - start,
      latencyMs: 0,
      error: err?.message || "Elasticsearch ping failed",
    };
  }
}

export const ES_MAPPINGS = {
  users: {
    mappings: {
      properties: {
        userId: { type: "keyword" },
        displayName: {
          type: "text",
          fields: {
            keyword: { type: "keyword", ignore_above: 256 },
            suggest: { type: "search_as_you_type" },
          },
        },
        bio: { type: "text" },
        city: {
          type: "text",
          fields: { keyword: { type: "keyword", ignore_above: 256 } },
        },
        country: { type: "keyword" },
        interests: {
          type: "text",
          fields: { keyword: { type: "keyword", ignore_above: 256 } },
        },
        preferredActivities: { type: "keyword" },
        gender: { type: "keyword" },
        age: { type: "integer" },
        isVerified: { type: "boolean" },
        discoveryVisible: { type: "boolean" },
        location: { type: "geo_point" },
        updatedAt: { type: "date" },
        syncVersion: { type: "long" },
      },
    },
  },
  activities: {
    mappings: {
      properties: {
        activityId: { type: "keyword" },
        organizerId: { type: "keyword" },
        title: {
          type: "text",
          fields: {
            keyword: { type: "keyword", ignore_above: 256 },
            suggest: { type: "search_as_you_type" },
          },
        },
        description: { type: "text" },
        category: { type: "keyword" },
        locationName: {
          type: "text",
          fields: {
            keyword: { type: "keyword", ignore_above: 256 },
            suggest: { type: "search_as_you_type" },
          },
        },
        meetingPointVenue: { type: "text" },
        date: { type: "date" },
        status: { type: "keyword" },
        genderPreference: { type: "keyword" },
        maxParticipants: { type: "integer" },
        currentAcceptedCount: { type: "integer" },
        location: { type: "geo_point" },
        updatedAt: { type: "date" },
        syncVersion: { type: "long" },
      },
    },
  },
  travelPlans: {
    mappings: {
      properties: {
        travelPlanId: { type: "keyword" },
        organizerId: { type: "keyword" },
        destination: {
          type: "text",
          fields: {
            keyword: { type: "keyword", ignore_above: 256 },
            suggest: { type: "search_as_you_type" },
          },
        },
        departureCity: {
          type: "text",
          fields: { keyword: { type: "keyword", ignore_above: 256 } },
        },
        travelStyle: { type: "keyword" },
        interests: {
          type: "text",
          fields: { keyword: { type: "keyword", ignore_above: 256 } },
        },
        plannedAttractions: { type: "text" },
        budgetMin: { type: "float" },
        budgetMax: { type: "float" },
        startDate: { type: "date" },
        endDate: { type: "date" },
        status: { type: "keyword" },
        groupSizeMax: { type: "integer" },
        currentAcceptedCount: { type: "integer" },
        location: { type: "geo_point" },
        updatedAt: { type: "date" },
        syncVersion: { type: "long" },
      },
    },
  },
} as const;
