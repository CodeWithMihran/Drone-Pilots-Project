export const PLATFORM_CHANNEL = "aerolink:platform";

export function userChannel(userId: string): string {
  return `aerolink:user:${userId}`;
}

export const REALTIME_EVENTS = {
  JOB_CREATED: "job:created",
  JOB_UPDATED: "job:updated",
  JOB_DELETED: "job:deleted",
  APPLICATION_CREATED: "application:created",
  APPLICATION_UPDATED: "application:updated",
  CERTIFICATION_SUBMITTED: "certification:submitted",
  CERTIFICATION_REVIEWED: "certification:reviewed",
  PAYMENT_COMPLETED: "payment:completed",
  REVIEW_CREATED: "review:created",
  USER_REGISTERED: "user:registered",
  USER_STATUS_CHANGED: "user:status-changed",
  PILOT_PROFILE_UPDATED: "pilot:updated",
  COMPANY_PROFILE_UPDATED: "company:updated",
  NOTIFICATION_NEW: "notification:new",
  NOTIFICATION_READ: "notification:read",
  RECONNECTED: "realtime:reconnected",
} as const;

export type RealtimeEventName =
  (typeof REALTIME_EVENTS)[keyof typeof REALTIME_EVENTS];

export interface RealtimeEventPayload {
  jobId?: string;
  companyId?: string;
  pilotId?: string;
  assignedPilotId?: string;
  applicationId?: string;
  certificationId?: string;
  paymentId?: string;
  reviewId?: string;
  revieweeId?: string;
  reviewerId?: string;
  userId?: string;
  notificationId?: string;
  role?: string;
  status?: string;
  approvalStatus?: string;
  paymentStatus?: string;
  serviceType?: string;
  amount?: number;
  title?: string;
  type?: string;
  timestamp?: number;
}
