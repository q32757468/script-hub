import type { ComponentProps } from "react";
import { Icon, type IconName } from "./Icon";
import { classes } from "./classNames";

type ButtonVariant =
  "default" | "primary" | "subtle-danger" | "stop" | "text" | "muted-icon";
type ButtonSize = "default" | "page" | "icon" | "text";

const buttonBase =
  "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[7px] border text-[13px] leading-[1.5] transition-[background,border-color,box-shadow] duration-150 focus-visible:outline-[3px] focus-visible:outline-blue/40 focus-visible:outline-offset-[3px] enabled:active:translate-y-px";

const buttonDisabledState = "disabled:cursor-not-allowed disabled:opacity-45";
const buttonLoadingState = "disabled:cursor-wait disabled:opacity-85";

const buttonHover =
  "enabled:hover:border-blue-border enabled:hover:bg-[#f7f9ff] enabled:hover:text-[#1a2033] enabled:hover:shadow-[0_2px_8px_rgba(61,77,168,0.08)]";

const buttonVariants: Record<ButtonVariant, string> = {
  default: `border-[#d6dce9] bg-white text-[#2f3852] shadow-[0_1px_2px_rgba(26,32,51,0.03)] ${buttonHover}`,
  primary:
    "border-transparent bg-blue text-white shadow-[0_4px_12px_rgba(79,95,190,0.28)] enabled:hover:border-transparent enabled:hover:bg-blue-deep enabled:hover:text-white",
  "subtle-danger": `border-[#d6dce9] bg-white text-[#b25148] shadow-[0_1px_2px_rgba(26,32,51,0.03)] ${buttonHover}`,
  stop: `border-[#ecc2b8] bg-[#fff2ee] text-[#a04335] enabled:hover:border-[#e3a799] enabled:hover:bg-[#ffe9e3] enabled:hover:text-[#8f382b]`,
  text: "border-transparent bg-transparent text-blue-deep enabled:hover:bg-white",
  "muted-icon": "border-transparent bg-transparent text-muted",
};

const iconButtonVariants: Record<Exclude<ButtonVariant, "text">, string> = {
  default: `border-transparent bg-transparent text-[#404a66] ${buttonHover}`,
  primary: `border-transparent bg-transparent text-blue-deep ${buttonHover}`,
  "subtle-danger": `border-transparent bg-transparent text-[#b75b53] ${buttonHover}`,
  stop: `border-transparent bg-transparent text-[#a54e42] ${buttonHover}`,
  "muted-icon": `border-transparent bg-transparent text-muted aria-expanded:text-blue-deep ${buttonHover}`,
};

const buttonSizes: Record<ButtonSize, string> = {
  default: "px-2.5 py-[5px]",
  page: "px-3 py-1.5 max-[760px]:px-2.5",
  icon: "min-w-[30px] p-1.5",
  text: "px-0 py-[5px]",
};

export type ButtonProps = ComponentProps<"button"> & {
  icon?: IconName;
  loading?: boolean;
  size?: ButtonSize;
  variant?: ButtonVariant;
};

export function Button({
  icon,
  loading = false,
  disabled = false,
  size = "default",
  variant = "default",
  className,
  children,
  ...props
}: ButtonProps) {
  const iconName = loading ? "loader" : icon;
  const busyState = loading || Boolean(props["aria-busy"]);
  return (
    <button
      {...props}
      disabled={disabled || loading}
      aria-busy={busyState || undefined}
      data-loading={busyState ? "true" : undefined}
      className={classes(
        buttonBase,
        busyState ? buttonLoadingState : buttonDisabledState,
        size === "icon"
          ? iconButtonVariants[variant === "text" ? "default" : variant]
          : buttonVariants[variant],
        buttonSizes[size],
        className,
      )}
    >
      {iconName && (
        <Icon
          name={iconName}
          size={15}
          className={loading ? "animate-spin" : undefined}
        />
      )}
      {children}
    </button>
  );
}
