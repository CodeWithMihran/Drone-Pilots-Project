export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { connectToDatabase } from "@/lib/mongodb";
import { requireRole } from "@/lib/permissions";
import { Payment } from "@/models/Payment";
import { Job } from "@/models/Job";
import { Notification } from "@/models/Notification";
import { PaymentSchema } from "@/lib/validations";
import { REALTIME_EVENTS } from "@/lib/realtime-events";
import { publishRealtimeBatch, publishUserNotifications } from "@/lib/realtime-server";

export async function POST(req: NextRequest) {
  try {
    const auth = await requireRole(["COMPANY"]);
    if (auth.errorResponse) return auth.errorResponse;

    const body = await req.json();
    const validation = PaymentSchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json(
        { error: validation.error.errors[0].message },
        { status: 400 }
      );
    }

    const { jobId, amount, notes, razorpayOrderId, razorpayPaymentId, razorpaySignature } = body;

    await connectToDatabase();

    const job = await Job.findById(jobId);
    if (!job) {
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }

    if (job.companyId.toString() !== auth.user.id) {
      return NextResponse.json(
        { error: "Unauthorized. You can only release payment for your own projects." },
        { status: 403 }
      );
    }

    if (!job.assignedPilotId) {
      return NextResponse.json(
        { error: "No pilot is assigned to this project to receive payment." },
        { status: 400 }
      );
    }

    if (job.status !== "COMPLETED") {
      return NextResponse.json(
        { error: "Payments can only be released after the job is marked COMPLETED." },
        { status: 400 }
      );
    }

    if (job.approvalStatus && job.approvalStatus !== "APPROVED") {
      return NextResponse.json(
        { error: "Payments can only be released after the completed mission deliverables are approved by the company." },
        { status: 400 }
      );
    }

    // Check if already paid
    const existingPayment = await Payment.findOne({
      jobId: job._id,
      status: "PAID",
    });

    if (existingPayment) {
      return NextResponse.json(
        { error: "Payment has already been issued for this completed project." },
        { status: 409 }
      );
    }

    // Determine final payment amount from accepted proposal or agreed amount
    const finalAmount = job.agreedAmount || amount || job.budget;

    const transactionId = `TXN-DRN-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`;

    const payment = await Payment.create({
      jobId: job._id,
      companyId: auth.user.id,
      pilotId: job.assignedPilotId,
      applicationId: job.acceptedApplicationId,
      amount: finalAmount,
      currency: "INR",
      status: "PAID",
      transactionId,
      paymentMethod: razorpayPaymentId ? "Razorpay Gateway" : "Escrow Direct Transfer",
      razorpayOrderId: razorpayOrderId || undefined,
      razorpayPaymentId: razorpayPaymentId || undefined,
      razorpaySignature: razorpaySignature || undefined,
      notes: notes || "Approved flight mission milestone release.",
    });

    // Update job paymentStatus
    job.paymentStatus = "PAID";
    await job.save();

    // Notify pilot
    await Notification.create({
      userId: job.assignedPilotId,
      title: "Payment Received! 💰",
      message: `You received a payout of $${finalAmount.toLocaleString()} for completing "${job.title}". (Ref: ${transactionId})`,
      type: "PAYMENT",
      link: "/pilot/earnings",
    });

    const pilotIdStr = job.assignedPilotId.toString();
    await Promise.allSettled([
      publishRealtimeBatch([
        {
          event: REALTIME_EVENTS.PAYMENT_COMPLETED,
          payload: {
            paymentId: payment._id.toString(),
            jobId: job._id.toString(),
            companyId: auth.user.id,
            pilotId: pilotIdStr,
            amount: finalAmount,
          },
        },
        {
          event: REALTIME_EVENTS.JOB_UPDATED,
          payload: {
            jobId: job._id.toString(),
            companyId: auth.user.id,
            assignedPilotId: pilotIdStr,
            paymentStatus: "PAID",
          },
        },
      ]),
      publishUserNotifications([pilotIdStr], {
        title: "Payment Received!",
        type: "PAYMENT",
        jobId: job._id.toString(),
      }),
    ]);

    return NextResponse.json(
      {
        message: "Payment successfully processed and released to pilot!",
        payment,
      },
      { status: 201 }
    );
  } catch (error: any) {
    console.error("Process payment error:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
