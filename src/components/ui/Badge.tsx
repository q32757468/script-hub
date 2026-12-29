import type { ReactNode } from "react";
import { statusText } from "../../domain";
import { classes } from "./classNames";

const badgeVariants: Record<string, string> = {
  idle: "bg-[#eef0f6] text-[#566079]",
  info: "bg-blue-soft text-blue-deep",
  running: "bg-[#e3f5ee] text-status-success",
  succeeded: "bg-[#e3f5ee] text-status-success",
  failed: "bg-[#fcebe7] text-status-danger",
  abnormal: "bg-[#fcebe7] text-status-danger",
  starting: "bg-[#faf0dc] text-status-warning",
  stopping: "bg-[#faf0dc] text-status-warning",
};

export function Badge({
  status = "idle",
  children,
  className,
}: {
  status?: string;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={classes(
        "inline-flex items-center gap-[5px] whitespace-nowrap rounded-md px-[7px] py-[3px] text-[12px] leading-[16px]",
        badgeVariants[status] ?? badgeVariants.idle,
        className,
      )}
    >
      <span aria-hidden="true" className="size-[5px] rounded-full bg-current" />
      {children ?? statusText[status] ?? status}
    </span>
  );
}
