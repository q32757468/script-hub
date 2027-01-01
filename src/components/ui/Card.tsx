import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export function Card({ className, ...props }: ComponentProps<"section">) {
  return (
    <section
      {...props}
      className={cn(
        "rounded-card border border-glass-edge bg-glass shadow-[0_1px_2px_rgba(16,24,40,0.04)]",
        className,
      )}
    />
  );
}
