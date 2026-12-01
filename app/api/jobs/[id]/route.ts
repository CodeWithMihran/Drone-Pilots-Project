import mongoose from "mongoose";
export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { connectToDatabase } from "@/lib/mongodb";
import { getAuthSession, requireAuthUser } from "@/lib/permissions";
import { Job } from "@/models/Job";
import { User } from "@/models/User";
import { CompanyProfile } from "@/models/CompanyProfile";
import { PilotProfile } from "@/models/PilotProfile";
import { Certification } from "@/models/Certification";
import { Application } from "@/models/Application";
import { Review } from "@/models/Review";
import { Notification } from "@/models/Notification";
import { Payment } from "@/models/Payment";
import { calculateMatchScore } from "@/lib/matching";
import { REALTIME_EVENTS } from "@/lib/realtime-events";
import { publishPlatformEvent, publishUserNotifications } from "@/lib/realtime-server";

export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    await connectToDatabase();
    const { id } = params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }

    const job = await Job.findById(id)
      .populate("companyId", "name email phone profileImage location")
      .populate("assignedPilotId", "name email phone profileImage location")
      .lean();

    if (!job) {
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }

    const companyProfile = await CompanyProfile.findOne({
      userId: (job.companyId as any)._id || job.companyId,
    }).lean();

    const applicationsCount = await Application.countDocuments({ jobId: job._id });

    // Check if session user is pilot, whether already applied, compute match score
    const sessionUser = await getAuthSession();
    let existingApplication: any = null;
    let matchResult: any = null;
    let pilotCerts: any[] = [];
    let isPilotVerified = false;
    let hasReviewed = false;

    if (sessionUser) {
      if (sessionUser.role === "PILOT") {
        existingApplication = await Application.findOne({
          jobId: job._id,
          pilotId: sessionUser.id,
        }).lean();

        const pilotProfile = await PilotProfile.findOne({ userId: sessionUser.id }).lean();
        const pilotUser = await User.findById(sessionUser.id).lean();
        pilotCerts = await Certification.find({ pilotId: sessionUser.id }).lean();

        const now = new Date();
        isPilotVerified = pilotCerts.some(
          (c) => c.status === "VERIFIED" && new Date(c.expiryDate) > now
        );

        if (pilotProfile && pilotUser) {
          matchResult = calculateMatchScore(
            {
              userId: sessionUser.id,
              experience: pilotProfile.experience,
              skills: pilotProfile.skills,
              equipment: pilotProfile.equipment,
              availability: pilotProfile.availability,
              serviceAreas: pilotProfile.serviceAreas,
              location: pilotUser.location,
              certifications: pilotCerts.map((c) => ({
                type: c.type,
                status: c.status,
                expiryDate: c.expiryDate,
              })),
            },
            {
              serviceType: job.serviceType,
              location: job.location,
              requiredCertification: job.requiredCertification,
              requiredExperience: job.requiredExperience,
              requiredEquipment: job.requiredEquipment,
            }
          );
        }
      }

      // Check if user has already left a review for this job
      const review = await Review.findOne({
        jobId: job._id,
        reviewerId: sessionUser.id,
      }).lean();
      if (review) hasReviewed = true;
    }

    const payment = await Payment.findOne({ jobId: job._id }).sort({ createdAt: -1 }).lean();
    let agreedAmount = job.agreedAmount;
    if (!agreedAmount) {
      const acceptedApp = await Application.findOne({ jobId: job._id, status: "ACCEPTED" }).lean();
      agreedAmount = acceptedApp?.bidAmount || job.budget;
    }

    return NextResponse.json({
      job: {
        ...job,
        agreedAmount: agreedAmount || job.budget,
        approvalStatus: job.approvalStatus || (job.status === "COMPLETED" ? "APPROVED" : "NOT_SUBMITTED"),
        paymentStatus: payment?.status === "PAID" ? "PAID" : (job.paymentStatus || (job.status === "COMPLETED" ? "PENDING" : "UNPAID")),
        payment,
        companyProfile,
        applicationsCount,
        existingApplication,
        matchResult,
        isPilotVerified,
        hasReviewed,
      },
    });
  } catch (error: any) {
    console.error("Get job error:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function PUT(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const auth = await requireAuthUser();
    if (auth.errorResponse) return auth.errorResponse;

    const { id } = params;
    await connectToDatabase();

    const job = await Job.findById(id);
    if (!job) {
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }

    const body = await req.json();
    const {
      status,
      title,
      description,
      budget,
      requiredEquipment,
      requirements,
      approvalStatus,
      revisionNotes,
      completionNotes,
      paymentStatus,
    } = body;

    const isCompanyOwner = job.companyId.toString() === auth.user.id;
    const isAssignedPilot = job.assignedPilotId?.toString() === auth.user.id;
    const isAdmin = auth.user.role === "ADMIN";

    if (!isCompanyOwner && !isAssignedPilot && !isAdmin) {
      return NextResponse.json(
        { error: "Unauthorized. You cannot modify this job." },
        { status: 403 }
      );
    }

    // Ensure agreedAmount is populated if missing
    if (!job.agreedAmount && job.assignedPilotId) {
      const acceptedApp = await Application.findOne({
        jobId: job._id,
        status: "ACCEPTED",
      }).lean();
      job.agreedAmount = acceptedApp?.bidAmount || job.budget;
    }

    // Pilot workflow transitions:
    if (isAssignedPilot && !isCompanyOwner && !isAdmin) {
      if (status) {
        if (status !== "IN_PROGRESS" && status !== "COMPLETED") {
          return NextResponse.json(
            { error: "Assigned pilot can only update progress to IN_PROGRESS or COMPLETED." },
            { status: 403 }
          );
        }

        if (status === "IN_PROGRESS") {
          job.status = "IN_PROGRESS";
          if (job.approvalStatus === "REVISION_REQUESTED") {
            job.approvalStatus = "NOT_SUBMITTED";
          }
          await Notification.create({
            userId: job.companyId,
            title: `Mission Flight Started 🚁`,
            message: `The assigned pilot has begun flight operations for "${job.title}".`,
            type: "JOB",
            link: `/company/jobs`,
          });
        } else if (status === "COMPLETED") {
          job.status = "COMPLETED";
          job.approvalStatus = "PENDING";
          if (completionNotes) job.completionNotes = completionNotes;

          await Notification.create({
            userId: job.companyId,
            title: `Mission Completed — Review Required 📋`,
            message: `The assigned pilot has completed flight operations for "${job.title}". Please inspect deliverables and approve or request revision.`,
            type: "JOB",
            link: `/company/jobs`,
          });
        }
      }
    }

    // Company or Admin workflow & approval transitions:
    if (isCompanyOwner || isAdmin) {
      // 1. Approval / Revision workflow
      if (approvalStatus) {
        if (approvalStatus === "APPROVED") {
          job.approvalStatus = "APPROVED";
          job.paymentStatus = "PENDING"; // Awaiting company to release payment

          if (job.assignedPilotId) {
            await Notification.create({
              userId: job.assignedPilotId,
              title: `Mission Deliverables Approved! 🎉`,
              message: `The client has approved your completed deliverables for "${job.title}". Payout authorization is in progress.`,
              type: "JOB",
              link: `/pilot/active-jobs?tab=completed`,
            });
          }
        } else if (approvalStatus === "REVISION_REQUESTED") {
          job.status = "IN_PROGRESS";
          job.approvalStatus = "REVISION_REQUESTED";
          job.revisionNotes = revisionNotes || "Client requested deliverables revision.";

          if (job.assignedPilotId) {
            await Notification.create({
              userId: job.assignedPilotId,
              title: `Deliverables Revision Requested ⚠️`,
              message: `The client requested revision for "${job.title}": ${job.revisionNotes}`,
              type: "JOB",
              link: `/pilot/active-jobs`,
            });
          }
        }
      }

      // 2. Direct status update
      if (status && !approvalStatus) {
        job.status = status;
        if (job.assignedPilotId) {
          await Notification.create({
            userId: job.assignedPilotId,
            title: `Job Status: ${job.title}`,
            message: `Job status was updated to ${status.replace(/_/g, " ")}.`,
            type: "JOB",
            link: `/jobs/${job._id}`,
          });
        }
      }

      // 3. Payment status update
      if (paymentStatus) {
        job.paymentStatus = paymentStatus;
      }

      // 4. Content edits
      if (title) job.title = title;
      if (description) job.description = description;
      if (budget) job.budget = budget;
      if (requiredEquipment) job.requiredEquipment = requiredEquipment;
      if (requirements) job.requirements = requirements;
    }

    await job.save();

    const notifiedUsers: string[] = [];
    if (isAssignedPilot && !isCompanyOwner) {
      notifiedUsers.push(job.companyId.toString());
    } else if ((isCompanyOwner || isAdmin) && job.assignedPilotId) {
      notifiedUsers.push(job.assignedPilotId.toString());
    }

    await Promise.allSettled([
      publishPlatformEvent(REALTIME_EVENTS.JOB_UPDATED, {
        jobId: job._id.toString(),
        companyId: job.companyId.toString(),
        assignedPilotId: job.assignedPilotId?.toString(),
        status: job.status,
        approvalStatus: job.approvalStatus,
        paymentStatus: job.paymentStatus,
      }),
      publishUserNotifications(notifiedUsers, {
        title: `Job Updated: ${job.title}`,
        type: "JOB",
        jobId: job._id.toString(),
      }),
    ]);

    return NextResponse.json({
      message: "Job updated successfully!",
      job,
    });
  } catch (error: any) {
    console.error("Update job error:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const auth = await requireAuthUser();
    if (auth.errorResponse) return auth.errorResponse;

    const { id } = params;
    await connectToDatabase();

    const job = await Job.findById(id);
    if (!job) {
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }

    const isCompanyOwner = job.companyId.toString() === auth.user.id;
    const isAdmin = auth.user.role === "ADMIN";

    if (!isCompanyOwner && !isAdmin) {
      return NextResponse.json(
        { error: "Unauthorized. You can only delete your own jobs." },
        { status: 403 }
      );
    }

    // Set job to CANCELLED
    job.status = "CANCELLED";
    await job.save();

    await publishPlatformEvent(REALTIME_EVENTS.JOB_DELETED, {
      jobId: job._id.toString(),
      companyId: job.companyId.toString(),
    });

    return NextResponse.json({ message: "Job cancelled successfully." });
  } catch (error: any) {
    console.error("Delete job error:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
