export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { connectToDatabase } from "@/lib/mongodb";
import { User } from "@/models/User";
import { PilotProfile } from "@/models/PilotProfile";
import { CompanyProfile } from "@/models/CompanyProfile";
import { Certification } from "@/models/Certification";
import { Notification } from "@/models/Notification";
import { RegisterSchema } from "@/lib/validations";
import { REALTIME_EVENTS } from "@/lib/realtime-events";
import { publishRealtimeBatch, publishUserNotifications } from "@/lib/realtime-server";

export async function POST(req: NextRequest) {
  try {
    await connectToDatabase();
    const body = await req.json();

    const validation = RegisterSchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json(
        { error: validation.error.errors[0].message },
        { status: 400 }
      );
    }

    const {
      name,
      email,
      password,
      role,
      phone,
      city,
      state,
      country,
      companyName,
      industry,
    } = validation.data;

    // Security check: Only PILOT or COMPANY can be registered publicly
    if (role !== "PILOT" && role !== "COMPANY") {
      return NextResponse.json(
        { error: "Public registration is only available for Pilots and Companies." },
        { status: 400 }
      );
    }

    const existingUser = await User.findOne({
      email: email.toLowerCase().trim(),
    });

    if (existingUser) {
      return NextResponse.json(
        { error: "An account with this email already exists. Please sign in." },
        { status: 409 }
      );
    }

    const passwordHash = await bcrypt.hash(password, 12);

    // Format phone with +91 without duplication if provided
    let formattedPhone = "";
    if (phone && phone.trim()) {
      const digits = phone.replace(/\D/g, "");
      const tenDigits = digits.length === 12 && digits.startsWith("91") ? digits.slice(2) : digits;
      formattedPhone = tenDigits ? `+91${tenDigits}` : "";
    }

    const newUser = await User.create({
      name: name.trim(),
      email: email.toLowerCase().trim(),
      passwordHash,
      role,
      phone: formattedPhone,
      location: {
        city,
        state,
        country: country || "United States",
      },
      status: "ACTIVE",
    });

    if (role === "PILOT") {
      await PilotProfile.create({
        userId: newUser._id,
        experience: 1,
        skills: ["Commercial Drone Pilot", "Aerial Mapping", "Photography"],
        specializations: ["Real Estate Mapping", "Aerial Photography"],
        equipment: ["DJI Mavic 3 Pro", "DJI Air 3"],
        availability: "AVAILABLE",
        serviceAreas: [`${city}, ${state}`],
        rate: 75,
        rating: 5.0,
        totalReviews: 0,
        bio: `Licensed commercial drone operator based in ${city}, ${state}.`,
      });

      // Automatically provision initial pending FAA Part 107 certification requiring admin verification
      const certNumber = `FAA-${Math.floor(1000000 + Math.random() * 9000000)}-COMM`;
      await Certification.create({
        pilotId: newUser._id,
        type: "FAA Part 107 Commercial Remote Pilot",
        number: certNumber,
        issueDate: new Date(),
        expiryDate: new Date(Date.now() + 1000 * 60 * 60 * 24 * 365 * 2), // 2 years
        documentUrl: "https://images.unsplash.com/photo-1589829545856-d10d557cf95f",
        status: "PENDING",
      });

      // Notify platform administrators for compliance review
      const admins = await User.find({ role: "ADMIN", status: "ACTIVE" }).lean();
      for (const admin of admins) {
        await Notification.create({
          userId: admin._id,
          title: "New Pilot Certification Pending Verification",
          message: `${name} has registered as a pilot and submitted FAA Part 107 certification (${certNumber}) for verification.`,
          type: "CERTIFICATION",
          link: "/admin/certifications",
        });
      }

      await Notification.create({
        userId: newUser._id,
        title: "Welcome to AeroLink!",
        message: "Your pilot profile has been created. Your FAA Part 107 certification has been submitted and is pending administrator review.",
        type: "SYSTEM",
        link: "/pilot/certification",
      });
    } else if (role === "COMPANY") {
      await CompanyProfile.create({
        userId: newUser._id,
        companyName: companyName || `${name}'s Organization`,
        contactPerson: name,
        industry: industry || "Commercial Services",
        website: "",
        description: `Industrial operations and drone services management for ${companyName || name}.`,
        rating: 5.0,
        totalReviews: 0,
      });

      await Notification.create({
        userId: newUser._id,
        title: "Welcome to Certified Drone Pilots!",
        message: "You can now post your first drone project and receive verified pilot proposals.",
        type: "SYSTEM",
        link: "/company/post-job",
      });
    }

    const realtimeEvents: any[] = [
      {
        event: REALTIME_EVENTS.USER_REGISTERED,
        payload: { userId: newUser._id.toString(), role: newUser.role },
      },
    ];
    if (role === "PILOT") {
      realtimeEvents.push({
        event: REALTIME_EVENTS.CERTIFICATION_SUBMITTED,
        payload: { pilotId: newUser._id.toString() },
      });
      const admins = await User.find({ role: "ADMIN", status: "ACTIVE" }).select("_id").lean();
      await publishUserNotifications(
        admins.map((a) => a._id.toString()),
        { title: "New Pilot Certification Pending Verification", type: "CERTIFICATION" }
      );
    }
    await publishRealtimeBatch(realtimeEvents);

    return NextResponse.json(
      {
        message: "Registration successful! You may now sign in.",
        user: {
          id: newUser._id,
          name: newUser.name,
          email: newUser.email,
          role: newUser.role,
        },
      },
      { status: 201 }
    );
  } catch (error: any) {
    console.error("[/api/auth/register] Registration error:", {
      message: error.message,
      code: error.code,
      name: error.name,
      stack: error.stack?.split("\n")[0],
    });

    // MongoDB duplicate key error (e.g. email already exists from a race condition)
    if (error.code === 11000) {
      return NextResponse.json(
        { error: "An account with this email already exists. Please sign in." },
        { status: 409 }
      );
    }

    // Connection error - Atlas unreachable
    if (error.name === "MongooseServerSelectionError" || error.name === "MongoNetworkError") {
      return NextResponse.json(
        { error: "Database connection failed. Please try again in a moment." },
        { status: 503 }
      );
    }

    return NextResponse.json(
      { error: error.message || "Failed to register account. Please try again." },
      { status: 500 }
    );
  }
}
