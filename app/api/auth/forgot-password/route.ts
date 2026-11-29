export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { connectToDatabase } from "@/lib/mongodb";
import { User } from "@/models/User";
import { PasswordResetToken } from "@/models/PasswordResetToken";
import { supabase } from "@/lib/supabase";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const email = (body?.email ?? "").toLowerCase().trim();

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json(
        { error: "A valid email address is required." },
        { status: 400 }
      );
    }

    const origin =
      req.nextUrl.origin ||
      process.env.NEXTAUTH_URL ||
      "http://localhost:3000";

    await connectToDatabase();

    const user = await User.findOne({ email });

    let resetLink: string | undefined;

    if (user) {
      // Generate a secure, unique reset token
      const token = crypto.randomBytes(32).toString("hex");

      // Invalidate any existing unused tokens for this user
      await PasswordResetToken.updateMany(
        { userId: user._id, used: false },
        { used: true }
      );

      // Create new token record with 1 hour expiration
      await PasswordResetToken.create({
        userId: user._id,
        email: user.email,
        token,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        used: false,
      });

      resetLink = `${origin}/reset-password?token=${token}`;

      // Fallback Supabase call in try-catch so it never fails the request
      try {
        await supabase.auth.resetPasswordForEmail(email, {
          redirectTo: `${origin}/reset-password`,
        });
      } catch (_) {
        // Ignored
      }
    }

    return NextResponse.json({
      message:
        "If an account with that email exists, a password reset link has been sent to your email.",
      resetLink: process.env.NODE_ENV !== "production" ? resetLink : undefined,
    });
  } catch (error: any) {
    console.error("Forgot password API error:", error);
    return NextResponse.json(
      { error: error?.message || "An unexpected error occurred. Please try again." },
      { status: 500 }
    );
  }
}
