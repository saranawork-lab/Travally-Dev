import { NextResponse } from "next/server";
import db from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { cleanupExpiredConversations, getChatRetentionInfo } from "@/lib/chatRetention";
import { getDb } from "@/lib/mongo";
import { ObjectId } from "mongodb";
import { decryptChatMessage } from "@/lib/crypto";
import { CacheService } from "@/server/services/cacheService";
import { REDIS_KEYS } from "@/lib/redis";
import { BadgeService } from "@/server/services/badgeService";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { data: resultPayload } = await CacheService.getOrSet(
      REDIS_KEYS.chatsList(user.id),
      15,
      async () => {
        // Non-blocking background purge of conversations exceeding 7-day retention
        cleanupExpiredConversations().catch((err) =>
          console.warn("Background chat retention cleanup warning:", err)
        );

        const mongo = await getDb();

        // 1. Parallel fetch: participations, organized activities/trips, direct conversations, and unread counts
        const [participations, organizedActivities, organizedTrips, directDocs, unreadCountsByConv] =
          await Promise.all([
            db.participant.findMany({
              where: { userId: user.id },
              select: { activityId: true, travelPlanId: true },
            }),
            db.activity.findMany({
              where: { organizerId: user.id },
              select: { id: true },
            }),
            db.travelPlan.findMany({
              where: { organizerId: user.id },
              select: { id: true },
            }),
            mongo
              .collection("Conversation")
              .find({
                type: "DIRECT",
                participantIds: user.id,
                deletedBy: { $ne: user.id },
              })
              .sort({ updatedAt: -1 })
              .toArray(),
            BadgeService.getUnreadMap(user.id),
          ]);

        const allActivityIds = Array.from(
          new Set([
            ...participations.map((p) => p.activityId).filter((x): x is string => Boolean(x)),
            ...organizedActivities.map((a) => a.id),
          ])
        );
        const allTravelPlanIds = Array.from(
          new Set([
            ...participations.map((p) => p.travelPlanId).filter((x): x is string => Boolean(x)),
            ...organizedTrips.map((t) => t.id),
          ])
        );

        // 2. Batch-fetch group conversations, direct peer users, and direct latest messages in parallel
        const otherUserIds = Array.from(
          new Set(
            directDocs
              .map((doc) => (doc.participantIds || []).find((uid: string) => uid !== user.id))
              .filter((uid): uid is string => Boolean(uid) && ObjectId.isValid(uid))
          )
        );
        const directObjectIds = directDocs.map((d) => d._id);

        const [conversations, otherUsers, latestDirectMsgs] = await Promise.all([
          allActivityIds.length > 0 || allTravelPlanIds.length > 0
            ? db.conversation.findMany({
                where: {
                  OR: [
                    ...(allActivityIds.length > 0 ? [{ activityId: { in: allActivityIds } }] : []),
                    ...(allTravelPlanIds.length > 0 ? [{ travelPlanId: { in: allTravelPlanIds } }] : []),
                  ],
                },
                select: {
                  id: true,
                  title: true,
                  type: true,
                  updatedAt: true,
                  activityId: true,
                  travelPlanId: true,
                  activity: {
                    select: {
                      id: true,
                      title: true,
                      category: true,
                      date: true,
                      startTime: true,
                      approxDurationHours: true,
                      locationName: true,
                      status: true,
                      imageUrl: true,
                      updatedAt: true,
                    },
                  },
                  travelPlan: {
                    select: {
                      id: true,
                      destination: true,
                      departureCity: true,
                      startDate: true,
                      endDate: true,
                      travelStyle: true,
                      status: true,
                      imageUrl: true,
                      updatedAt: true,
                    },
                  },
                  messages: {
                    take: 1,
                    orderBy: { createdAt: "desc" },
                    select: {
                      id: true,
                      content: true,
                      createdAt: true,
                      senderId: true,
                      sender: {
                        select: {
                          id: true,
                          profile: { select: { displayName: true, avatarUrl: true } },
                        },
                      },
                    },
                  },
                },
                orderBy: { updatedAt: "desc" },
              })
            : Promise.resolve([]),
          otherUserIds.length > 0
            ? db.user.findMany({
                where: { id: { in: otherUserIds } },
                select: {
                  id: true,
                  profile: {
                    select: {
                      displayName: true,
                      avatarUrl: true,
                      isVerified: true,
                    },
                  },
                },
              })
            : Promise.resolve([]),
          directObjectIds.length > 0
            ? mongo
                .collection("Message")
                .aggregate([
                  { $match: { conversationId: { $in: directObjectIds } } },
                  { $sort: { createdAt: -1 } },
                  { $group: { _id: "$conversationId", doc: { $first: "$$ROOT" } } },
                ])
                .toArray()
            : Promise.resolve([]),
        ]);

        const otherUserMap = new Map(otherUsers.map((u) => [u.id, u]));
        const latestMsgMap = new Map(latestDirectMsgs.map((m) => [m._id.toString(), m.doc]));

        const directConversations = directDocs
          .map((doc) => {
            const otherUserId = (doc.participantIds || []).find((uid: string) => uid !== user.id);
            const otherUser = otherUserId ? otherUserMap.get(otherUserId) : null;

            if (!otherUser) {
              mongo.collection("Message").deleteMany({ conversationId: doc._id }).catch(() => {});
              mongo.collection("Conversation").deleteOne({ _id: doc._id }).catch(() => {});
              return null;
            }

            const latest = latestMsgMap.get(doc._id.toString());
            return {
              id: doc._id.toString(),
              title: otherUser.profile?.displayName || "Companion",
              type: "DIRECT",
              otherUser: otherUser.profile
                ? {
                    id: otherUser.id,
                    displayName: otherUser.profile.displayName,
                    avatarUrl: otherUser.profile.avatarUrl,
                    isVerified: otherUser.profile.isVerified,
                  }
                : null,
              updatedAt: doc.updatedAt || doc.createdAt,
              activityId: null,
              travelPlanId: null,
              activity: null,
              travelPlan: null,
              participantIds: doc.participantIds,
              messages: latest
                ? [
                    {
                      id: latest._id.toString(),
                      content: latest.content,
                      createdAt: latest.createdAt,
                      senderId: latest.senderId?.toString(),
                      sender: {
                        id: latest.senderId?.toString(),
                        profile: {
                          displayName:
                            latest.senderId?.toString() === user.id
                              ? user.displayName
                              : otherUser.profile?.displayName || "Companion",
                          avatarUrl:
                            latest.senderId?.toString() === user.id
                              ? user.avatarUrl
                              : otherUser.profile?.avatarUrl,
                        },
                      },
                    },
                  ]
                : [],
            };
          })
          .filter((c): c is NonNullable<typeof c> => c !== null);

        // Filter group conversations hidden by this user or orphaned
        let deletedGroupIdSet = new Set<string>();
        if (conversations.length > 0) {
          const groupObjectIds = conversations
            .map((c) => (ObjectId.isValid(c.id) ? new ObjectId(c.id) : null))
            .filter((id): id is ObjectId => id !== null);
          if (groupObjectIds.length > 0) {
            const deletedDocs = await mongo
              .collection("Conversation")
              .find(
                { _id: { $in: groupObjectIds }, deletedBy: user.id },
                { projection: { _id: 1 } }
              )
              .toArray();
            deletedGroupIdSet = new Set(deletedDocs.map((d) => d._id.toString()));
          }
        }

        const validGroupConversations = conversations.filter((c) => {
          if (deletedGroupIdSet.has(c.id)) return false;
          if (c.type === "ACTIVITY" && !c.activity) return false;
          if (c.type === "TRAVEL" && !c.travelPlan) return false;
          return true;
        });

        const allConvs = [...validGroupConversations, ...directConversations];
        allConvs.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());

        await Promise.all(
          allConvs.map(async (conv) => {
            if (conv.messages && conv.messages[0]?.content) {
              try {
                conv.messages[0].content = await decryptChatMessage(conv.messages[0].content, conv.id);
              } catch (err) {
                console.warn("Failed to decrypt latest message for conv:", conv.id, err);
              }
            }
          })
        );

        const decorated = allConvs.map((conv) => ({
          ...conv,
          unreadCount: unreadCountsByConv[conv.id] || 0,
          retentionInfo: getChatRetentionInfo(conv as any),
        }));

        return { conversations: decorated };
      }
    );

    const response = NextResponse.json(resultPayload);
    response.headers.set("Cache-Control", "private, s-maxage=5, stale-while-revalidate=30");
    return response;
  } catch (error) {
    console.error("GET chats error:", error);
    return NextResponse.json({ error: "Failed to fetch conversations" }, { status: 500 });
  }
}
