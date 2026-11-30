import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { cleanupExpiredConversations, getChatRetentionInfo } from "@/lib/chatRetention";
import { getDb } from "@/lib/mongo";
import { ObjectId } from "mongodb";
import { decryptChatMessage } from "@/lib/crypto";
import { userChatsCache, CHATS_CACHE_TTL_MS } from "@/lib/chatsCache";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // Return instant cached response if queried within 10 seconds
    const cached = userChatsCache.get(user.id);
    if (cached && Date.now() - cached.timestamp < CHATS_CACHE_TTL_MS) {
      const res = NextResponse.json(cached.data);
      res.headers.set("Cache-Control", "private, s-maxage=5, stale-while-revalidate=30");
      return res;
    }

    // 1. Non-blocking background purge of conversations exceeding 7-day retention
    cleanupExpiredConversations().catch((err) =>
      console.warn("Background chat retention cleanup warning:", err)
    );

    // 2. Get all activities and trips where the user is a participant OR the host/organizer
    const [participations, organizedActivities, organizedTrips] = await Promise.all([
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
    ]);

    const participantActivityIds = participations.map((p) => p.activityId).filter(Boolean) as string[];
    const participantTravelIds = participations.map((p) => p.travelPlanId).filter(Boolean) as string[];

    const allActivityIds = Array.from(
      new Set([...participantActivityIds, ...organizedActivities.map((a) => a.id)])
    );
    const allTravelPlanIds = Array.from(
      new Set([...participantTravelIds, ...organizedTrips.map((t) => t.id)])
    );

    // 3. Fetch activity/trip conversations matching these activities or trips
    const conversations = (allActivityIds.length > 0 || allTravelPlanIds.length > 0)
      ? await db.conversation.findMany({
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
      : [];

    // 4. Fetch DIRECT 1-on-1 conversations from MongoDB (excluding ones deleted by this user)
    const mongo = await getDb();
    const directDocs = await mongo
      .collection("Conversation")
      .find({
        type: "DIRECT",
        participantIds: user.id,
        deletedBy: { $ne: user.id },
      })
      .sort({ updatedAt: -1 })
      .toArray();

    const rawDirectConversations = await Promise.all(
      directDocs.map(async (doc) => {
        const otherUserId = (doc.participantIds || []).find((uid: string) => uid !== user.id);
        let otherUser = null;
        if (otherUserId) {
          otherUser = await db.user.findUnique({
            where: { id: otherUserId },
            include: { profile: true },
          });
        }

        // Cascade purge direct chat if other user account has been deleted
        if (!otherUser) {
          mongo.collection("Message").deleteMany({ conversationId: doc._id }).catch(() => {});
          mongo.collection("Conversation").deleteOne({ _id: doc._id }).catch(() => {});
          return null;
        }

        const lastMsg = await mongo
          .collection("Message")
          .find({ conversationId: doc._id })
          .sort({ createdAt: -1 })
          .limit(1)
          .toArray();

        const latest = lastMsg[0];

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
    );

    const directConversations = rawDirectConversations.filter(
      (c): c is NonNullable<typeof c> => c !== null
    );

    // Filter group conversations whose parent activity/trip was deleted or hidden by this user
    let deletedGroupIdSet = new Set<string>();
    if (conversations.length > 0) {
      const groupObjectIds = conversations
        .map((c) => {
          try {
            return new ObjectId(c.id);
          } catch {
            return null;
          }
        })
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

    // Merge and decorate with 7-day retention details
    const allConvs = [...validGroupConversations, ...directConversations];
    allConvs.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());

    // Decrypt latest message content for each conversation so clients immediately display the actual snippet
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

    // Calculate unread message counts for each conversation
    const allConvIds = allConvs.map((c) => c.id);
    const unreadCountsByConv: Record<string, number> = {};

    if (allConvIds.length > 0) {
      try {
        const unreadMessages = await db.message.findMany({
          where: {
            conversationId: { in: allConvIds },
            senderId: { not: user.id },
          },
          select: {
            id: true,
            conversationId: true,
            readBy: true,
          },
        });

        for (const msg of unreadMessages) {
          try {
            const readList: string[] = JSON.parse(msg.readBy || "[]");
            if (!readList.includes(user.id)) {
              unreadCountsByConv[msg.conversationId] =
                (unreadCountsByConv[msg.conversationId] || 0) + 1;
            }
          } catch {
            unreadCountsByConv[msg.conversationId] =
              (unreadCountsByConv[msg.conversationId] || 0) + 1;
          }
        }
      } catch (err) {
        console.warn("Failed to compute unread counts for conversations:", err);
      }
    }

    const decorated = allConvs.map((conv) => ({
      ...conv,
      unreadCount: unreadCountsByConv[conv.id] || 0,
      retentionInfo: getChatRetentionInfo(conv as any),
    }));

    const resultPayload = { conversations: decorated };
    userChatsCache.set(user.id, { data: resultPayload, timestamp: Date.now() });

    const response = NextResponse.json(resultPayload);
    response.headers.set("Cache-Control", "private, s-maxage=5, stale-while-revalidate=30");
    return response;
  } catch (error) {
    console.error("GET chats error:", error);
    return NextResponse.json({ error: "Failed to fetch conversations" }, { status: 500 });
  }
}
