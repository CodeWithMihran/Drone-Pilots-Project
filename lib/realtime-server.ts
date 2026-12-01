import { createClient, SupabaseClient } from "@supabase/supabase-js";
import {
  PLATFORM_CHANNEL,
  REALTIME_EVENTS,
  RealtimeEventName,
  RealtimeEventPayload,
  userChannel,
} from "./realtime-events";

const supabaseUrl =
  process.env.NEXT_PUBLIC_SUPABASE_URL ||
  "https://augiuwcyrhsdqhsbtrgd.supabase.co";

const supabaseKey =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  "sb_publishable_XroOfCyWoL4lEgVDdeaVQQ_rSE9tAgc";

let serverClient: SupabaseClient | null = null;

function getServerRealtimeClient(): SupabaseClient {
  if (!serverClient) {
    serverClient = createClient(supabaseUrl, supabaseKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
  }
  return serverClient;
}

const BROADCAST_TIMEOUT_MS = 2500;

async function sendBroadcast(
  topic: string,
  event: RealtimeEventName,
  payload: RealtimeEventPayload
): Promise<void> {
  const client = getServerRealtimeClient();
  const channel = client.channel(topic);
  const enrichedPayload: RealtimeEventPayload = {
    ...payload,
    timestamp: payload.timestamp ?? Date.now(),
  };

  try {
    await Promise.race([
      channel.httpSend(event, enrichedPayload),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("Realtime broadcast timeout")), BROADCAST_TIMEOUT_MS)
      ),
    ]);
  } catch (err) {
    console.warn(`[Realtime] Broadcast failed for ${topic} (${event}):`, err);
  } finally {
    try {
      await client.removeChannel(channel);
    } catch {
      // Ignore cleanup errors for ephemeral httpSend channels
    }
  }
}

export interface BroadcastBatchItem {
  topic?: string;
  event: RealtimeEventName;
  payload?: RealtimeEventPayload;
}

/**
 * Publishes a single event to the global platform WebSocket channel.
 * Never throws so API route mutations succeed even if realtime experiences transient issues.
 */
export async function publishPlatformEvent(
  event: RealtimeEventName,
  payload: RealtimeEventPayload = {}
): Promise<void> {
  await sendBroadcast(PLATFORM_CHANNEL, event, payload);
}

/**
 * Publishes an event to a specific user's private WebSocket channel.
 */
export async function publishUserEvent(
  userId: string,
  event: RealtimeEventName,
  payload: RealtimeEventPayload = {}
): Promise<void> {
  if (!userId) return;
  await sendBroadcast(userChannel(userId), event, { ...payload, userId });
}

/**
 * Publishes multiple platform and user-targeted events concurrently.
 */
export async function publishRealtimeBatch(
  items: BroadcastBatchItem[]
): Promise<void> {
  if (!items.length) return;
  await Promise.allSettled(
    items.map((item) =>
      sendBroadcast(
        item.topic || PLATFORM_CHANNEL,
        item.event,
        item.payload || {}
      )
    )
  );
}

/**
 * Helper to emit a real-time notification event to one or more users.
 */
export async function publishUserNotifications(
  userIds: string[],
  payload: Omit<RealtimeEventPayload, "userId"> = {}
): Promise<void> {
  const uniqueIds = Array.from(new Set(userIds.filter(Boolean)));
  if (!uniqueIds.length) return;
  await Promise.allSettled(
    uniqueIds.map((uid) =>
      publishUserEvent(uid, REALTIME_EVENTS.NOTIFICATION_NEW, payload)
    )
  );
}
