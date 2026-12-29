import type { ComponentProps } from "react";
import { classes } from "./classNames";

export function Card({ className, ...props }: ComponentProps<"section">) {
  return (
    <section
      {...props}
      className={classes(
        "rounded-card border border-glass-edge bg-glass shadow-[0_1px_2px_rgba(16,24,40,0.04)]",
        className,
      )}
    />
  );
}
