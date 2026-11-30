import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { getDb } from "@/lib/mongo";
import { ObjectId } from "mongodb";
import { invalidateUserChatsCache } from "@/lib/chatsCache";

export const dynamic = "force-dynamic";

/**
 * PATCH /api/chats/[id]
 * Updates conversation / group details (e.g., group profile picture, title).
 */
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id: conversationId } = params;
    const body = await req.json();
    const { imageUrl, title } = body;

    const conversation = await db.conversation.findUnique({
      where: { id: conversationId },
      include: {
        activity: true,
        travelPlan: true,
      },
    });

    if (!conversation) {
      return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    }

    const isHost =
      (conversation.activity && conversation.activity.organizerId === user.id) ||
      (conversation.travelPlan && conversation.travelPlan.organizerId === user.id) ||
      user.role === "ADMIN";

    if (!isHost) {
      return NextResponse.json(
        { error: "Only the group host or organizer has permission to edit group settings." },
        { status: 403 }
      );
    }

    if (imageUrl) {
      if (conversation.activityId) {
        await db.activity.update({
          where: { id: conversation.activityId },
          data: { imageUrl },
        });
      } else if (conversation.travelPlanId) {
        await db.travelPlan.update({
          where: { id: conversation.travelPlanId },
          data: { imageUrl },
        });
      }
    }

    if (title && title.trim()) {
      await db.conversation.update({
        where: { id: conversationId },
        data: { title: title.trim() },
      });
    }

    return NextResponse.json({ success: true, imageUrl, title });
  } catch (error) {
    console.error("PATCH chat error:", error);
    return NextResponse.json({ error: "Failed to update group" }, { status: 500 });
  }
}

/**
 * DELETE /api/chats/[id]
 * - ?mode=delete : Deletes a DIRECT conversation (and its messages), or hides a group conversation for the current user.
 * - default      : Clears all messages in the conversation.
 */
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id: conversationId } = params;
    const mode = req.nextUrl.searchParams.get("mode");
    invalidateUserChatsCache(user.id);

    if (mode === "delete") {
      let convObjectId: ObjectId;
      try {
        convObjectId = new ObjectId(conversationId);
      } catch {
        return NextResponse.json({ error: "Invalid conversation ID" }, { status: 400 });
      }

      const mongo = await getDb();
      const conv = await mongo.collection("Conversation").findOne({ _id: convObjectId });
      if (!conv) {
        return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
      }

      if (conv.type === "DIRECT" || (!conv.activityId && !conv.travelPlanId)) {
        const participants: string[] = Array.isArray(conv.participantIds) ? conv.participantIds : [];
        if (!participants.includes(user.id) && user.role !== "ADMIN") {
          return NextResponse.json({ error: "Forbidden" }, { status: 403 });
        }

        await db.message.deleteMany({ where: { conversationId } });
        await mongo.collection("Conversation").deleteOne({ _id: convObjectId });
        for (const pid of participants) {
          invalidateUserChatsCache(pid);
        }
      } else {
        await mongo.collection("Conversation").updateOne(
          { _id: convObjectId },
          { $addToSet: { deletedBy: user.id } }
        );
      }

      return NextResponse.json({ success: true, deleted: true, message: "Chat deleted successfully" });
    }

    // Default: Delete all messages belonging to this conversation
    await db.message.deleteMany({
      where: { conversationId },
    });

    return NextResponse.json({ success: true, message: "Chat cleared successfully" });
  } catch (error) {
    console.error("DELETE chat error:", error);
    return NextResponse.json({ error: "Failed to delete chat" }, { status: 500 });
  }
}
