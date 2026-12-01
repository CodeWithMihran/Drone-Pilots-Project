"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { useSession } from "next-auth/react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase";
import {
  PLATFORM_CHANNEL,
  REALTIME_EVENTS,
  RealtimeEventName,
  RealtimeEventPayload,
  userChannel,
} from "@/lib/realtime-events";

export type RealtimeConnectionStatus =
  | "CONNECTING"
  | "CONNECTED"
  | "RECONNECTING"
  | "DISCONNECTED"
  | "ERROR";

export type RealtimeListener = (
  payload: RealtimeEventPayload,
  event: RealtimeEventName
) => void;

interface RealtimeContextValue {
  status: RealtimeConnectionStatus;
  lastError: string | null;
  reconnectAttempts: number;
  subscribe: (
    events: RealtimeEventName | RealtimeEventName[],
    listener: RealtimeListener
  ) => () => void;
}

const RealtimeContext = createContext<RealtimeContextValue>({
  status: "DISCONNECTED",
  lastError: null,
  reconnectAttempts: 0,
  subscribe: () => () => {},
});

const ALL_PLATFORM_EVENTS: RealtimeEventName[] = [
  REALTIME_EVENTS.JOB_CREATED,
  REALTIME_EVENTS.JOB_UPDATED,
  REALTIME_EVENTS.JOB_DELETED,
  REALTIME_EVENTS.APPLICATION_CREATED,
  REALTIME_EVENTS.APPLICATION_UPDATED,
  REALTIME_EVENTS.CERTIFICATION_SUBMITTED,
  REALTIME_EVENTS.CERTIFICATION_REVIEWED,
  REALTIME_EVENTS.PAYMENT_COMPLETED,
  REALTIME_EVENTS.REVIEW_CREATED,
  REALTIME_EVENTS.USER_REGISTERED,
  REALTIME_EVENTS.USER_STATUS_CHANGED,
  REALTIME_EVENTS.PILOT_PROFILE_UPDATED,
  REALTIME_EVENTS.COMPANY_PROFILE_UPDATED,
];

const ALL_USER_EVENTS: RealtimeEventName[] = [
  REALTIME_EVENTS.NOTIFICATION_NEW,
  REALTIME_EVENTS.NOTIFICATION_READ,
];

export function RealtimeProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const { data: session } = useSession();
  const userId =
    ((session?.user as any)?.id as string | undefined) ||
    ((session?.user as any)?._id as string | undefined) ||
    null;

  const [status, setStatus] = useState<RealtimeConnectionStatus>("CONNECTING");
  const [lastError, setLastError] = useState<string | null>(null);
  const [reconnectAttempts, setReconnectAttempts] = useState(0);

  const listenersRef = useRef<Map<RealtimeEventName, Set<RealtimeListener>>>(
    new Map()
  );
  const platformChannelRef = useRef<RealtimeChannel | null>(null);
  const userChannelRef = useRef<RealtimeChannel | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const attemptsRef = useRef(0);
  const wasDisconnectedRef = useRef(false);
  const mountedRef = useRef(true);
  const hiddenAtRef = useRef<number | null>(null);

  const dispatchEvent = useCallback(
    (event: RealtimeEventName, payload: RealtimeEventPayload = {}) => {
      const listeners = listenersRef.current.get(event);
      if (!listeners || listeners.size === 0) return;

      listeners.forEach((listener) => {
        try {
          listener(payload, event);
        } catch (err) {
          console.error(`[Realtime] Listener error for ${event}:`, err);
        }
      });
    },
    []
  );

  const subscribe = useCallback(
    (
      events: RealtimeEventName | RealtimeEventName[],
      listener: RealtimeListener
    ) => {
      const eventList = Array.isArray(events) ? events : [events];
      eventList.forEach((evt) => {
        let set = listenersRef.current.get(evt);
        if (!set) {
          set = new Set();
          listenersRef.current.set(evt, set);
        }
        set.add(listener);
      });

      return () => {
        eventList.forEach((evt) => {
          const set = listenersRef.current.get(evt);
          if (set) {
            set.delete(listener);
            if (set.size === 0) {
              listenersRef.current.delete(evt);
            }
          }
        });
      };
    },
    []
  );

  const clearReconnectTimer = useCallback(() => {
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  const teardownChannel = useCallback(
    async (channelRef: React.MutableRefObject<RealtimeChannel | null>) => {
      const ch = channelRef.current;
      channelRef.current = null;
      if (ch) {
        try {
          await supabase.removeChannel(ch);
        } catch {
          // Ignore channel teardown error
        }
      }
    },
    []
  );

  const connectChannels = useCallback(
    async (targetUserId: string | null) => {
      if (!mountedRef.current) return;
      clearReconnectTimer();

      if (typeof navigator !== "undefined" && !navigator.onLine) {
        wasDisconnectedRef.current = true;
        setStatus("DISCONNECTED");
        return;
      }

      setStatus(attemptsRef.current > 0 ? "RECONNECTING" : "CONNECTING");

      await Promise.all([
        teardownChannel(platformChannelRef),
        teardownChannel(userChannelRef),
      ]);

      if (!mountedRef.current) return;

      const scheduleReconnect = (reason: string) => {
        if (!mountedRef.current || reconnectTimerRef.current) return;
        wasDisconnectedRef.current = true;
        attemptsRef.current += 1;
        setReconnectAttempts(attemptsRef.current);
        setLastError(reason);
        setStatus("RECONNECTING");

        const baseDelay = Math.min(
          1000 * Math.pow(2, attemptsRef.current - 1),
          30000
        );
        const jitter = Math.floor(Math.random() * 500);
        reconnectTimerRef.current = setTimeout(() => {
          reconnectTimerRef.current = null;
          connectChannels(targetUserId);
        }, baseDelay + jitter);
      };

      // 1. Platform channel subscription
      const platformChannel = supabase.channel(PLATFORM_CHANNEL, {
        config: {
          broadcast: { self: false },
        },
      });

      ALL_PLATFORM_EVENTS.forEach((evt) => {
        platformChannel.on("broadcast", { event: evt }, (msg) => {
          dispatchEvent(evt, (msg?.payload || {}) as RealtimeEventPayload);
        });
      });

      platformChannelRef.current = platformChannel;

      platformChannel.subscribe((subStatus, err) => {
        if (!mountedRef.current) return;
        if (platformChannelRef.current !== platformChannel) return;

        if (subStatus === "SUBSCRIBED") {
          const recovered = wasDisconnectedRef.current;
          wasDisconnectedRef.current = false;
          attemptsRef.current = 0;
          setReconnectAttempts(0);
          setLastError(null);
          setStatus("CONNECTED");
          if (recovered) {
            dispatchEvent(REALTIME_EVENTS.RECONNECTED, {
              timestamp: Date.now(),
            });
          }
        } else if (subStatus === "CHANNEL_ERROR") {
          scheduleReconnect(err?.message || "WebSocket channel error");
        } else if (subStatus === "TIMED_OUT") {
          scheduleReconnect("WebSocket connection timed out");
        } else if (subStatus === "CLOSED") {
          // Only treat unexpected closure as reconnect trigger
          if (platformChannelRef.current === platformChannel) {
            scheduleReconnect("WebSocket connection closed");
          }
        }
      });

      // 2. Per-user private notification channel subscription
      if (targetUserId) {
        const uChannel = supabase.channel(userChannel(targetUserId), {
          config: {
            broadcast: { self: false },
          },
        });

        ALL_USER_EVENTS.forEach((evt) => {
          uChannel.on("broadcast", { event: evt }, (msg) => {
            dispatchEvent(evt, (msg?.payload || {}) as RealtimeEventPayload);
          });
        });

        userChannelRef.current = uChannel;

        uChannel.subscribe((subStatus, err) => {
          if (!mountedRef.current) return;
          if (userChannelRef.current !== uChannel) return;

          if (subStatus === "CHANNEL_ERROR" || subStatus === "TIMED_OUT") {
            console.warn(
              "[Realtime] User channel issue:",
              subStatus,
              err?.message || ""
            );
          }
        });
      }
    },
    [clearReconnectTimer, dispatchEvent, teardownChannel]
  );

  useEffect(() => {
    mountedRef.current = true;
    connectChannels(userId);

    const handleOnline = () => {
      attemptsRef.current = 0;
      connectChannels(userId);
    };

    const handleOffline = () => {
      clearReconnectTimer();
      wasDisconnectedRef.current = true;
      setStatus("DISCONNECTED");
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        hiddenAtRef.current = Date.now();
        return;
      }

      const hiddenDuration = hiddenAtRef.current
        ? Date.now() - hiddenAtRef.current
        : 0;
      hiddenAtRef.current = null;

      const pState = platformChannelRef.current?.state;
      const uState = userId ? userChannelRef.current?.state : "joined";

      if (pState !== "joined" || (userId && uState !== "joined")) {
        wasDisconnectedRef.current = true;
        attemptsRef.current = 0;
        connectChannels(userId);
      } else if (hiddenDuration > 15000) {
        dispatchEvent(REALTIME_EVENTS.RECONNECTED, { timestamp: Date.now() });
      }
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      mountedRef.current = false;
      clearReconnectTimer();
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      teardownChannel(platformChannelRef);
      teardownChannel(userChannelRef);
    };
  }, [userId, clearReconnectTimer, connectChannels, dispatchEvent, teardownChannel]);

  return (
    <RealtimeContext.Provider
      value={{
        status,
        lastError,
        reconnectAttempts,
        subscribe,
      }}
    >
      {children}
    </RealtimeContext.Provider>
  );
}

export function useRealtime() {
  return useContext(RealtimeContext);
}

interface UseRealtimeEventOptions {
  debounceMs?: number;
  includeReconnect?: boolean;
  filter?: (payload: RealtimeEventPayload, event: RealtimeEventName) => boolean;
}

/**
 * Subscribes to one or more real-time WebSocket events with automatic debouncing
 * and reconnect catch-up synchronization.
 */
export function useRealtimeEvent(
  events: RealtimeEventName | RealtimeEventName[],
  handler: RealtimeListener,
  options: UseRealtimeEventOptions = {}
) {
  const { subscribe } = useRealtime();
  const { debounceMs = 150, includeReconnect = true, filter } = options;

  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  const filterRef = useRef(filter);
  filterRef.current = filter;

  const eventsKey = Array.isArray(events) ? events.join("|") : events;

  useEffect(() => {
    const baseEvents = Array.isArray(events) ? events : [events];
    const subscribedEvents = includeReconnect
      ? Array.from(new Set([...baseEvents, REALTIME_EVENTS.RECONNECTED]))
      : baseEvents;

    let timer: ReturnType<typeof setTimeout> | null = null;

    const unsubscribe = subscribe(subscribedEvents, (payload, event) => {
      if (
        event !== REALTIME_EVENTS.RECONNECTED &&
        filterRef.current &&
        !filterRef.current(payload, event)
      ) {
        return;
      }

      if (debounceMs <= 0) {
        handlerRef.current(payload, event);
        return;
      }

      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        handlerRef.current(payload, event);
      }, debounceMs);
    });

    return () => {
      if (timer) clearTimeout(timer);
      unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventsKey, debounceMs, includeReconnect, subscribe]);
}
