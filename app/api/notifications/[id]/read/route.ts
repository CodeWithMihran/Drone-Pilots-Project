import mongoose from "mongoose";
export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { connectToDatabase } from "@/lib/mongodb";
import { requireAuthUser } from "@/lib/permissions";
import { Notification } from "@/models/Notification";
import { REALTIME_EVENTS } from "@/lib/realtime-events";
import { publishUserEvent } from "@/lib/realtime-server";

export async function PUT(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const auth = await requireAuthUser();
    if (auth.errorResponse) return auth.errorResponse;

    const { id } = params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Notification not found" }, { status: 404 });
    }
    await connectToDatabase();

    const notif = await Notification.findOneAndUpdate(
      { _id: id, userId: auth.user.id },
      { read: true },
      { new: true }
    );

    if (!notif) {
      return NextResponse.json({ error: "Notification not found" }, { status: 404 });
    }

    await publishUserEvent(auth.user.id, REALTIME_EVENTS.NOTIFICATION_READ, {
      notificationId: id,
    });

    return NextResponse.json({ message: "Marked as read", notification: notif });
  } catch (error: any) {
    console.error("Mark notification read error:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
