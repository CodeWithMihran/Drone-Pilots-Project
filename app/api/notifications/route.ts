export const dynamic = "force-dynamic";

import { NextResponse } from "next/server";
import { connectToDatabase } from "@/lib/mongodb";
import { requireAuthUser } from "@/lib/permissions";
import { Notification } from "@/models/Notification";
import mongoose from "mongoose";

export async function GET() {
  try {
    const auth = await requireAuthUser();
    if (auth.errorResponse) return auth.errorResponse;

    await connectToDatabase();

    const userIdStr = auth.user.id || (auth.user as any)._id;
    if (!userIdStr || !mongoose.Types.ObjectId.isValid(userIdStr)) {
      return NextResponse.json({ notifications: [], unreadCount: 0 });
    }

    const userId = new mongoose.Types.ObjectId(userIdStr);

    const notifications = await Notification.find({ userId })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();

    const unreadCount = await Notification.countDocuments({
      userId,
      read: false,
    });

    return NextResponse.json({ notifications, unreadCount });
  } catch (error: any) {
    console.error("Fetch notifications error:", error.message || error);
    // Graceful fallback to prevent noisy 500 console errors on transient network issues
    return NextResponse.json({ notifications: [], unreadCount: 0 }, { status: 200 });
  }
}
