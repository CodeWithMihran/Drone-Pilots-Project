export const dynamic = "force-dynamic";

import { NextResponse } from "next/server";
import { connectToDatabase } from "@/lib/mongodb";
import { requireAuthUser } from "@/lib/permissions";
import { Notification } from "@/models/Notification";
import { REALTIME_EVENTS } from "@/lib/realtime-events";
import { publishUserEvent } from "@/lib/realtime-server";

export async function PUT() {
  try {
    const auth = await requireAuthUser();
    if (auth.errorResponse) return auth.errorResponse;

    await connectToDatabase();

    await Notification.updateMany(
      { userId: auth.user.id, read: false },
      { read: true }
    );

    await publishUserEvent(auth.user.id, REALTIME_EVENTS.NOTIFICATION_READ, {});

    return NextResponse.json({ message: "All notifications marked as read." });
  } catch (error: any) {
    console.error("Mark all read error:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
