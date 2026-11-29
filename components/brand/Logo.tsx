import React from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";

export function Logo({
  href = "/",
  size = "md",
  showWordmark = true,
}: {
  href?: string;
  size?: "sm" | "md";
  showWordmark?: boolean;
}) {
  const iconSize = size === "sm" ? "w-8 h-8" : "w-9 h-9";

  return (
    <Link href={href} className="inline-flex items-center gap-2.5 text-foreground group select-none">
      {/* Favicon Project Logo - consistent in both light and dark mode */}
      <img
        src="/favicon.svg"
        alt="AeroLink Logo"
        width={36}
        height={36}
        className={cn(
          "rounded-xl object-contain transition-transform duration-200 group-hover:scale-105 shadow-xs shrink-0",
          iconSize
        )}
      />

      {showWordmark && (
        <div className="flex items-center leading-none">
          <span className="text-[19px] font-extrabold tracking-tight text-foreground font-sans">
            Aero<span className="text-[#fabf28]">Link</span>
          </span>
        </div>
      )}
    </Link>
  );
}

export default Logo;
