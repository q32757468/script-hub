import type { ComponentProps } from "react";
import * as SwitchPrimitive from "@radix-ui/react-switch";
import { cn } from "@/lib/utils";

function Switch({
  className,
  ...props
}: ComponentProps<typeof SwitchPrimitive.Root>) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        "peer relative inline-flex h-5 w-[34px] shrink-0 cursor-pointer items-center rounded-full border-0 bg-[#ccd3df] p-0 transition-colors duration-150 focus-visible:outline-[3px] focus-visible:outline-blue/40 focus-visible:outline-offset-[3px] disabled:cursor-not-allowed disabled:opacity-55 data-[state=checked]:bg-primary",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block size-[14px] translate-x-[3px] rounded-full bg-white shadow-[0_1px_2px_rgba(16,24,40,0.16)] transition-transform duration-150 data-[state=checked]:translate-x-[17px]"
      />
    </SwitchPrimitive.Root>
  );
}

export { Switch };
