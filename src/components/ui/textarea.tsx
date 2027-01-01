import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

function Textarea({ className, ...props }: ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "min-h-20 w-full min-w-0 resize-y rounded-[7px] border border-[rgba(115,121,153,0.19)] bg-white/66 px-2.5 py-1.5 text-[13px] leading-[1.5] text-[#202437] transition-[border-color,box-shadow] duration-150 outline-none placeholder:text-muted placeholder:opacity-100 focus:border-primary focus:shadow-[0_0_0_3px_color-mix(in_srgb,var(--color-blue)_8%,transparent)] disabled:cursor-not-allowed disabled:opacity-55 aria-invalid:border-status-danger aria-invalid:focus:shadow-[0_0_0_3px_rgba(160,67,53,0.12)]",
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
