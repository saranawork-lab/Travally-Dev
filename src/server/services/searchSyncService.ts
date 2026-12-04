import db from "@/lib/db";
import { getDb } from "@/lib/mongo";
import { getElasticsearchClient, getEsIndexNames, ES_MAPPINGS } from "@/lib/elasticsearch";
import { safeJsonParse } from "@/lib/utils";

export type SyncEntityType = "USER" | "ACTIVITY" | "TRAVEL_PLAN";
export type SyncAction = "UPSERT" | "DELETE";

export const SearchSyncService = {
  /**
   * Ensures all Elasticsearch indexes and aliases exist idempotently.
   */
  async ensureIndexes(): Promise<{ ok: boolean; details: Record<string, string> }> {
    const client = getElasticsearchClient();
    if (!client) {
      return { ok: false, details: { status: "Elasticsearch disabled or unconfigured" } };
    }

    const names = getEsIndexNames();
    const specs = [
      { index: names.users, alias: names.usersAlias, mapping: ES_MAPPINGS.users },
      { index: names.activities, alias: names.activitiesAlias, mapping: ES_MAPPINGS.activities },
      { index: names.travelPlans, alias: names.travelPlansAlias, mapping: ES_MAPPINGS.travelPlans },
    ];

    const details: Record<string, string> = {};
    for (const spec of specs) {
      const exists = await client.indices.exists({ index: spec.index });
      if (!exists) {
        await client.indices.create({
          index: spec.index,
          mappings: spec.mapping.mappings as any,
          aliases: { [spec.alias]: {} },
        });
        details[spec.index] = "created";
      } else {
        details[spec.index] = "exists";
      }
    }

    return { ok: true, details };
  },

  /**
   * Enqueues a durable outbox event in MongoDB and attempts immediate async sync to Elasticsearch.
   * Guarantees eventual consistency even if Elasticsearch is temporarily unreachable.
   */
  async enqueueSync(
    entityType: SyncEntityType,
    entityId: string,
    action: SyncAction = "UPSERT"
  ): Promise<void> {
    const version = Date.now();
    try {
      const mongo = await getDb();
      const outboxRes = await mongo.collection("search_outbox").insertOne({
        entityType,
        entityId,
        action,
        version,
        status: "PENDING",
        attempts: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      // Best-effort immediate sync if ES is enabled (non-blocking for API latency)
      const client = getElasticsearchClient();
      if (client) {
        this.syncSingle(entityType, entityId, action, version)
          .then(async (synced) => {
            if (synced) {
              await mongo.collection("search_outbox").updateOne(
                { _id: outboxRes.insertedId },
                { $set: { status: "DONE", updatedAt: new Date() } }
              );
            }
          })
          .catch(() => {});
      }
    } catch (err) {
      console.warn("[SearchSyncService] Failed to enqueue outbox event:", err);
    }
  },

  async syncSingle(
    entityType: SyncEntityType,
    entityId: string,
    action: SyncAction,
    version: number = Date.now()
  ): Promise<boolean> {
    const client = getElasticsearchClient();
    if (!client) return false;

    const names = getEsIndexNames();
    const indexName =
      entityType === "USER"
        ? names.usersAlias
        : entityType === "ACTIVITY"
        ? names.activitiesAlias
        : names.travelPlansAlias;

    if (action === "DELETE") {
      try {
        await client.delete({ index: indexName, id: entityId });
        return true;
      } catch (err: any) {
        if (err?.meta?.statusCode === 404) return true;
        return false;
      }
    }

    const doc = await this.buildSearchDocument(entityType, entityId, version);
    if (!doc) {
      // Record no longer exists in MongoDB -> remove from ES
      try {
        await client.delete({ index: indexName, id: entityId });
      } catch {}
      return true;
    }

    await client.index({
      index: indexName,
      id: entityId,
      document: doc,
      version,
      version_type: "external_gte",
    });
    return true;
  },

  async buildSearchDocument(
    entityType: SyncEntityType,
    entityId: string,
    version: number
  ): Promise<Record<string, any> | null> {
    if (entityType === "USER") {
      const user = await db.user.findUnique({
        where: { id: entityId },
        select: {
          id: true,
          profile: {
            select: {
              displayName: true,
              bio: true,
              city: true,
              country: true,
              interests: true,
              preferredActivities: true,
              gender: true,
              age: true,
              isVerified: true,
              discoveryVisible: true,
              updatedAt: true,
            },
          },
        },
      });
      if (!user || !user.profile) return null;
      return {
        userId: user.id,
        displayName: user.profile.displayName,
        bio: user.profile.bio || "",
        city: user.profile.city || "",
        country: user.profile.country || "",
        interests: safeJsonParse<string[]>(user.profile.interests, []),
        preferredActivities: safeJsonParse<string[]>(user.profile.preferredActivities, []),
        gender: user.profile.gender || null,
        age: user.profile.age ?? null,
        isVerified: user.profile.isVerified,
        discoveryVisible: user.profile.discoveryVisible,
        updatedAt: user.profile.updatedAt.toISOString(),
        syncVersion: version,
      };
    }

    if (entityType === "ACTIVITY") {
      const act = await db.activity.findUnique({
        where: { id: entityId },
        select: {
          id: true,
          organizerId: true,
          title: true,
          description: true,
          category: true,
          locationName: true,
          meetingPointVenue: true,
          date: true,
          status: true,
          genderPreference: true,
          maxParticipants: true,
          currentAcceptedCount: true,
          updatedAt: true,
        },
      });
      if (!act) return null;
      return {
        activityId: act.id,
        organizerId: act.organizerId,
        title: act.title,
        description: act.description,
        category: act.category,
        locationName: act.locationName,
        meetingPointVenue: act.meetingPointVenue || "",
        date: act.date.toISOString(),
        status: act.status,
        genderPreference: act.genderPreference,
        maxParticipants: act.maxParticipants,
        currentAcceptedCount: act.currentAcceptedCount,
        updatedAt: act.updatedAt.toISOString(),
        syncVersion: version,
      };
    }

    const trip = await db.travelPlan.findUnique({
      where: { id: entityId },
      select: {
        id: true,
        organizerId: true,
        destination: true,
        departureCity: true,
        travelStyle: true,
        interests: true,
        plannedAttractions: true,
        budgetMin: true,
        budgetMax: true,
        startDate: true,
        endDate: true,
        status: true,
        groupSizeMax: true,
        currentAcceptedCount: true,
        updatedAt: true,
      },
    });
    if (!trip) return null;
    return {
      travelPlanId: trip.id,
      organizerId: trip.organizerId,
      destination: trip.destination,
      departureCity: trip.departureCity,
      travelStyle: trip.travelStyle,
      interests: safeJsonParse<string[]>(trip.interests, []),
      plannedAttractions: safeJsonParse<string[]>(trip.plannedAttractions || "[]", []),
      budgetMin: trip.budgetMin ?? null,
      budgetMax: trip.budgetMax ?? null,
      startDate: trip.startDate.toISOString(),
      endDate: trip.endDate.toISOString(),
      status: trip.status,
      groupSizeMax: trip.groupSizeMax,
      currentAcceptedCount: trip.currentAcceptedCount,
      updatedAt: trip.updatedAt.toISOString(),
      syncVersion: version,
    };
  },

  /**
   * Processes pending outbox events with a MongoDB distributed lease lock
   * so concurrent workers/cron triggers never double-process the same batch.
   */
  async processOutboxBatch(limit: number = 100): Promise<{ processed: number; failed: number; locked?: boolean }> {
    const client = getElasticsearchClient();
    if (!client) return { processed: 0, failed: 0 };

    const mongo = await getDb();
    const now = new Date();
    const leaseMs = 30_000;
    const workerId = `worker_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;

    // Acquire distributed lease lock on cron_locks
    const lockRes = await mongo.collection("cron_locks").findOneAndUpdate(
      {
        _id: "search_outbox_worker" as any,
        $or: [{ lockedUntil: { $exists: false } }, { lockedUntil: { $lt: now } }],
      },
      {
        $set: {
          lockedBy: workerId,
          lockedAt: now,
          lockedUntil: new Date(now.getTime() + leaseMs),
        },
      },
      { upsert: true, returnDocument: "after" }
    ).catch(() => null);

    if (!lockRes || (lockRes as any).lockedBy !== workerId) {
      return { processed: 0, failed: 0, locked: true };
    }

    let processed = 0;
    let failed = 0;

    try {
      const events = await mongo
        .collection("search_outbox")
        .find({ status: { $in: ["PENDING", "FAILED"] }, attempts: { $lt: 5 } })
        .sort({ createdAt: 1 })
        .limit(limit)
        .toArray();

      for (const ev of events) {
        try {
          const ok = await this.syncSingle(ev.entityType, ev.entityId, ev.action, ev.version);
          if (ok) {
            await mongo.collection("search_outbox").updateOne(
              { _id: ev._id },
              { $set: { status: "DONE", syncedAt: new Date(), updatedAt: new Date() } }
            );
            processed++;
          } else {
            throw new Error("Sync returned false");
          }
        } catch (err: any) {
          failed++;
          await mongo.collection("search_outbox").updateOne(
            { _id: ev._id },
            {
              $set: { status: "FAILED", lastError: err?.message || "Sync failed", updatedAt: new Date() },
              $inc: { attempts: 1 },
            }
          );
        }
      }
    } finally {
      await mongo
        .collection("cron_locks")
        .updateOne(
          { _id: "search_outbox_worker" as any, lockedBy: workerId },
          { $set: { lockedUntil: new Date(0) } }
        )
        .catch(() => {});
    }

    return { processed, failed };
  },

  /**
   * Returns current outbox queue depth and synchronization lag metrics.
   */
  async getSyncStatus(): Promise<{
    pendingCount: number;
    failedCount: number;
    oldestPendingAgeMs: number;
  }> {
    const mongo = await getDb();
    const [pendingCount, failedCount, oldestPending] = await Promise.all([
      mongo.collection("search_outbox").countDocuments({ status: "PENDING" }),
      mongo.collection("search_outbox").countDocuments({ status: "FAILED", attempts: { $lt: 5 } }),
      mongo
        .collection("search_outbox")
        .find({ status: { $in: ["PENDING", "FAILED"] }, attempts: { $lt: 5 } })
        .sort({ createdAt: 1 })
        .limit(1)
        .toArray(),
    ]);

    const oldestPendingAgeMs =
      oldestPending[0]?.createdAt ? Date.now() - new Date(oldestPending[0].createdAt).getTime() : 0;

    return { pendingCount, failedCount, oldestPendingAgeMs };
  },

  /**
   * Bulk reindexes all Users, Activities, and TravelPlans from MongoDB into Elasticsearch.
   * Non-destructive to MongoDB.
   */
  async bulkReindexAll(): Promise<{ users: number; activities: number; travelPlans: number }> {
    const client = getElasticsearchClient();
    if (!client) {
      throw new Error("Elasticsearch is disabled or not configured.");
    }

    await this.ensureIndexes();
    const names = getEsIndexNames();
    const version = Date.now();

    const [users, activities, travelPlans] = await Promise.all([
      db.user.findMany({
        select: {
          id: true,
          profile: {
            select: {
              displayName: true,
              bio: true,
              city: true,
              country: true,
              interests: true,
              preferredActivities: true,
              gender: true,
              age: true,
              isVerified: true,
              discoveryVisible: true,
              updatedAt: true,
            },
          },
        },
      }),
      db.activity.findMany({
        select: {
          id: true,
          organizerId: true,
          title: true,
          description: true,
          category: true,
          locationName: true,
          meetingPointVenue: true,
          date: true,
          status: true,
          genderPreference: true,
          maxParticipants: true,
          currentAcceptedCount: true,
          updatedAt: true,
        },
      }),
      db.travelPlan.findMany({
        select: {
          id: true,
          organizerId: true,
          destination: true,
          departureCity: true,
          travelStyle: true,
          interests: true,
          plannedAttractions: true,
          budgetMin: true,
          budgetMax: true,
          startDate: true,
          endDate: true,
          status: true,
          groupSizeMax: true,
          currentAcceptedCount: true,
          updatedAt: true,
        },
      }),
    ]);

    const operations: any[] = [];

    let userCount = 0;
    for (const u of users) {
      if (!u.profile) continue;
      userCount++;
      operations.push({ index: { _index: names.usersAlias, _id: u.id, version, version_type: "external_gte" } });
      operations.push({
        userId: u.id,
        displayName: u.profile.displayName,
        bio: u.profile.bio || "",
        city: u.profile.city || "",
        country: u.profile.country || "",
        interests: safeJsonParse<string[]>(u.profile.interests, []),
        preferredActivities: safeJsonParse<string[]>(u.profile.preferredActivities, []),
        gender: u.profile.gender || null,
        age: u.profile.age ?? null,
        isVerified: u.profile.isVerified,
        discoveryVisible: u.profile.discoveryVisible,
        updatedAt: u.profile.updatedAt.toISOString(),
        syncVersion: version,
      });
    }

    for (const a of activities) {
      operations.push({ index: { _index: names.activitiesAlias, _id: a.id, version, version_type: "external_gte" } });
      operations.push({
        activityId: a.id,
        organizerId: a.organizerId,
        title: a.title,
        description: a.description,
        category: a.category,
        locationName: a.locationName,
        meetingPointVenue: a.meetingPointVenue || "",
        date: a.date.toISOString(),
        status: a.status,
        genderPreference: a.genderPreference,
        maxParticipants: a.maxParticipants,
        currentAcceptedCount: a.currentAcceptedCount,
        updatedAt: a.updatedAt.toISOString(),
        syncVersion: version,
      });
    }

    for (const t of travelPlans) {
      operations.push({ index: { _index: names.travelPlansAlias, _id: t.id, version, version_type: "external_gte" } });
      operations.push({
        travelPlanId: t.id,
        organizerId: t.organizerId,
        destination: t.destination,
        departureCity: t.departureCity,
        travelStyle: t.travelStyle,
        interests: safeJsonParse<string[]>(t.interests, []),
        plannedAttractions: safeJsonParse<string[]>(t.plannedAttractions || "[]", []),
        budgetMin: t.budgetMin ?? null,
        budgetMax: t.budgetMax ?? null,
        startDate: t.startDate.toISOString(),
        endDate: t.endDate.toISOString(),
        status: t.status,
        groupSizeMax: t.groupSizeMax,
        currentAcceptedCount: t.currentAcceptedCount,
        updatedAt: t.updatedAt.toISOString(),
        syncVersion: version,
      });
    }

    if (operations.length > 0) {
      const bulkRes = await client.bulk({ refresh: true, operations });
      if (bulkRes.errors) {
        console.warn("[SearchSyncService] Bulk reindex completed with some item errors.");
      }
    }

    return {
      users: userCount,
      activities: activities.length,
      travelPlans: travelPlans.length,
    };
  },
};
