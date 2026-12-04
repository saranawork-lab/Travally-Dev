#!/usr/bin/env node
/**
 * Idempotent MongoDB Index Inspection & Initialization Script.
 * Usage:
 *   node --env-file=.env scripts/mongo-indexes.mjs --inspect
 *   node --env-file=.env scripts/mongo-indexes.mjs --apply
 *
 * Never drops existing indexes. Safe for production.
 */
import { MongoClient } from "mongodb";

const uri = process.env.DATABASE_URL || process.env.MONGODB_URI;
if (!uri) {
  console.error("ERROR: DATABASE_URL or MONGODB_URI is not set.");
  process.exit(1);
}

const mode = process.argv.includes("--apply") ? "apply" : "inspect";

function resolveDbName(connectionUri) {
  const match = connectionUri.match(/\/([^/?]+)(\?|$)/);
  if (match && match[1] && !match[1].includes("@")) return match[1];
  return "travally";
}

const TARGET_INDEXES = [
  // Prisma-managed collections (supplemental compound & missing indexes)
  { collection: "Profile", keys: { city: 1 }, options: { name: "Profile_city_idx", background: true } },
  { collection: "Profile", keys: { discoveryVisible: 1 }, options: { name: "Profile_discoveryVisible_idx", background: true } },
  { collection: "Activity", keys: { status: 1, date: 1 }, options: { name: "Activity_status_date_idx", background: true } },
  { collection: "Activity", keys: { organizerId: 1, status: 1, date: 1 }, options: { name: "Activity_organizerId_status_date_idx", background: true } },
  { collection: "TravelPlan", keys: { status: 1, endDate: 1 }, options: { name: "TravelPlan_status_endDate_idx", background: true } },
  { collection: "TravelPlan", keys: { organizerId: 1, status: 1, startDate: 1 }, options: { name: "TravelPlan_organizerId_status_startDate_idx", background: true } },
  { collection: "Block", keys: { blockedId: 1 }, options: { name: "Block_blockedId_idx", background: true } },
  { collection: "Participant", keys: { activityId: 1 }, options: { name: "Participant_activityId_idx", background: true } },
  { collection: "Participant", keys: { travelPlanId: 1 }, options: { name: "Participant_travelPlanId_idx", background: true } },
  { collection: "Conversation", keys: { type: 1, participantIds: 1, updatedAt: -1 }, options: { name: "Conversation_type_participantIds_updatedAt_idx", background: true } },
  { collection: "Conversation", keys: { type: 1, updatedAt: -1 }, options: { name: "Conversation_type_updatedAt_idx", background: true } },
  { collection: "Message", keys: { conversationId: 1, senderId: 1, createdAt: -1 }, options: { name: "Message_conv_sender_created_idx", background: true } },
  { collection: "SafetySession", keys: { userId: 1, activityId: 1 }, options: { name: "SafetySession_userId_activityId_idx", background: true } },
  { collection: "SafetySession", keys: { userId: 1, travelPlanId: 1 }, options: { name: "SafetySession_userId_travelPlanId_idx", background: true } },
  { collection: "SafetySession", keys: { status: 1, nextCheckInAt: 1 }, options: { name: "SafetySession_status_nextCheckIn_idx", background: true } },

  // Raw MongoDB collections
  { collection: "community_posts", keys: { createdAt: -1 }, options: { name: "community_posts_createdAt_desc_idx", background: true } },
  { collection: "community_posts", keys: { authorId: 1, createdAt: -1 }, options: { name: "community_posts_authorId_createdAt_idx", background: true } },
  { collection: "user_presence", keys: { userId: 1 }, options: { name: "user_presence_userId_idx", unique: true, background: true } },
  { collection: "grow_initiatives", keys: { createdAt: -1 }, options: { name: "grow_initiatives_createdAt_desc_idx", background: true } },
  { collection: "grow_initiatives", keys: { organizerId: 1 }, options: { name: "grow_initiatives_organizerId_idx", background: true } },
  { collection: "treasure_drops", keys: { status: 1, createdAt: -1 }, options: { name: "treasure_drops_status_createdAt_idx", background: true } },
  { collection: "find_me_clues", keys: { userId: 1, createdAt: -1 }, options: { name: "find_me_clues_userId_createdAt_idx", background: true } },
  { collection: "find_me_saved", keys: { userId: 1, clueId: 1 }, options: { name: "find_me_saved_userId_clueId_idx", background: true } },
  { collection: "identity_verifications", keys: { userId: 1, createdAt: -1 }, options: { name: "identity_verifications_userId_createdAt_idx", background: true } },
  { collection: "active_calls", keys: { conversationId: 1, status: 1 }, options: { name: "active_calls_conv_status_idx", background: true } },
  { collection: "rate_limits", keys: { key: 1, expiresAt: 1 }, options: { name: "rate_limits_key_expiresAt_idx", background: true } },
  { collection: "search_outbox", keys: { status: 1, createdAt: 1 }, options: { name: "search_outbox_status_createdAt_idx", background: true } },
  { collection: "search_outbox", keys: { entityType: 1, entityId: 1, version: -1 }, options: { name: "search_outbox_entity_version_idx", background: true } },
];

async function main() {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 8000 });
  try {
    await client.connect();
    const db = client.db(resolveDbName(uri));

    if (mode === "inspect") {
      const cols = await db.listCollections().toArray();
      const summary = {};
      for (const col of cols) {
        const idxs = await db.collection(col.name).indexes();
        summary[col.name] = idxs.map((i) => ({ name: i.name, key: i.key, unique: !!i.unique }));
      }
      console.log(JSON.stringify(summary, null, 2));
      return;
    }

    console.log(`Applying ${TARGET_INDEXES.length} idempotent MongoDB indexes...`);
    let created = 0;
    let skipped = 0;

    for (const spec of TARGET_INDEXES) {
      const col = db.collection(spec.collection);
      const existing = await col.indexes().catch(() => []);
      const keyStr = JSON.stringify(spec.keys);
      const alreadyExists = existing.some(
        (idx) => idx.name === spec.options.name || JSON.stringify(idx.key) === keyStr
      );

      if (alreadyExists) {
        skipped++;
        continue;
      }

      try {
        await col.createIndex(spec.keys, spec.options);
        console.log(`  [+] Created ${spec.collection}.${spec.options.name}`);
        created++;
      } catch (err) {
        console.warn(`  [!] Warning creating ${spec.collection}.${spec.options.name}: ${err.message}`);
      }
    }

    console.log(`Done. Created: ${created}, Already existed: ${skipped}.`);
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error("MongoDB index script failed:", err.message);
  process.exit(1);
});
