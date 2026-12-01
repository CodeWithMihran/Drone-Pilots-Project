"use client";

import React, { useEffect } from "react";
import { SessionProvider } from "next-auth/react";
import { ThemeProvider } from "next-themes";
import { RealtimeProvider } from "@/components/realtime/RealtimeProvider";

export function Providers({ children }: { children: React.ReactNode }) {
  // Suppress third-party browser extension message channel disconnect errors
  useEffect(() => {
    const handleUnhandledRejection = (event: PromiseRejectionEvent) => {
      const msg = event?.reason?.message || String(event?.reason || "");
      if (
        msg.includes("message channel closed before a response was received") ||
        msg.includes("A listener indicated an asynchronous response")
      ) {
        event.preventDefault();
      }
    };

    window.addEventListener("unhandledrejection", handleUnhandledRejection);
    return () => window.removeEventListener("unhandledrejection", handleUnhandledRejection);
  }, []);

  return (
    <SessionProvider>
      <RealtimeProvider>
        <ThemeProvider
          attribute="class"
          defaultTheme="dark"
          enableSystem={true}
          disableTransitionOnChange={false}
        >
          {children}
        </ThemeProvider>
      </RealtimeProvider>
    </SessionProvider>
  );
}

export default Providers;
