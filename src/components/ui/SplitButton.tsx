import { Fragment, useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { Button, type ButtonProps } from "./Button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./dropdown-menu";
import { Icon, type IconName } from "./Icon";

export type ActionMenuItem = {
  id: string;
  label: string;
  icon?: IconName;
  variant?: "default" | "primary" | "stop";
  disabled?: boolean;
  dividerBefore?: boolean;
  onSelect: () => void;
};

export type SplitButtonAction = {
  label: string;
  icon?: IconName;
  variant?: ButtonProps["variant"];
  disabled?: boolean;
  loading?: boolean;
  onClick: () => void;
};

export type SplitButtonProps = {
  primaryAction: SplitButtonAction;
  items: ActionMenuItem[];
  menuLabel?: string;
  triggerAriaLabel?: string;
  menuDisabled?: boolean;
  active?: boolean;
  align?: "start" | "end";
  side?: "top" | "bottom";
  className?: string;
};

export function SplitButton({
  primaryAction,
  items,
  menuLabel = "更多操作",
  triggerAriaLabel = "展开更多操作",
  menuDisabled = false,
  active = true,
  align = "end",
  side = "top",
  className,
}: SplitButtonProps) {
  const [open, setOpen] = useState(false);
  const variant = primaryAction.variant ?? "primary";
  const loading = !!primaryAction.loading;
  const arrowDisabled =
    menuDisabled ||
    loading ||
    items.length === 0 ||
    (!!primaryAction.disabled && items.every((item) => item.disabled));

  useEffect(() => {
    if (arrowDisabled || !active) setOpen(false);
  }, [arrowDisabled, active]);

  return (
    <div
      className={cn("split-button", `split-button-${variant}`, className)}
      data-loading={loading ? "true" : undefined}
      data-main-disabled={
        primaryAction.disabled && !loading ? "true" : undefined
      }
    >
      <Button
        type="button"
        variant={variant}
        icon={primaryAction.icon}
        loading={loading}
        disabled={primaryAction.disabled}
        className="split-button-main rounded-r-none shadow-none enabled:active:translate-y-0"
        onClick={primaryAction.onClick}
      >
        {primaryAction.label}
      </Button>
      {items.length > 0 && (
        <DropdownMenu
          open={open && !arrowDisabled && active}
          onOpenChange={(next) => {
            if (!arrowDisabled && active) setOpen(next);
          }}
        >
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant={variant}
              disabled={arrowDisabled}
              aria-label={triggerAriaLabel}
              aria-busy={loading || undefined}
              className={cn(
                "dropdown-trigger split-button-arrow rounded-l-none px-[7px] shadow-none enabled:active:translate-y-0",
                variant !== "primary" && "-ml-px",
              )}
            >
              <Icon name="chevron-down" size={14} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align={align} side={side} aria-label={menuLabel}>
            {items.map((item, index) => (
              <Fragment key={item.id}>
                {item.dividerBefore && index > 0 && <DropdownMenuSeparator />}
                <DropdownMenuItem
                  variant={item.variant}
                  disabled={item.disabled}
                  onSelect={item.onSelect}
                >
                  {item.icon && <Icon name={item.icon} size={15} />}
                  <span>{item.label}</span>
                </DropdownMenuItem>
              </Fragment>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
