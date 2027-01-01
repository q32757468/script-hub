import type { ComponentProps } from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";
import { Icon, type IconName } from "./Icon";

const hoverOutline =
  "enabled:hover:border-blue-border enabled:hover:bg-[#f7f9ff] enabled:hover:text-[#1a2033] enabled:hover:shadow-[0_2px_8px_rgba(61,77,168,0.08)]";

export const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[7px] border text-[13px] leading-[1.5] transition-[background-color,border-color,box-shadow,color] duration-150 focus-visible:outline-[3px] focus-visible:outline-blue/40 focus-visible:outline-offset-[3px] enabled:active:translate-y-px disabled:cursor-not-allowed disabled:opacity-45 data-[loading=true]:cursor-wait data-[loading=true]:opacity-85",
  {
    variants: {
      variant: {
        default: `border-[#d6dce9] bg-white text-[#2f3852] shadow-[0_1px_2px_rgba(26,32,51,0.03)] ${hoverOutline}`,
        primary:
          "border-transparent bg-primary text-primary-foreground shadow-[0_4px_12px_rgba(79,95,190,0.28)] enabled:hover:border-transparent enabled:hover:bg-blue-deep enabled:hover:text-white",
        "subtle-danger": `border-[#d6dce9] bg-white text-[#b25148] shadow-[0_1px_2px_rgba(26,32,51,0.03)] ${hoverOutline}`,
        stop: "border-[#ecc2b8] bg-[#fff2ee] text-destructive enabled:hover:border-[#e3a799] enabled:hover:bg-[#ffe9e3] enabled:hover:text-[#8f382b]",
        text: "border-transparent bg-transparent text-blue-deep enabled:hover:bg-white",
        "muted-icon":
          "border-transparent bg-transparent text-muted aria-expanded:text-blue-deep",
      },
      size: {
        default: "px-2.5 py-[5px]",
        page: "px-3 py-1.5 max-[760px]:px-2.5",
        icon: "min-w-[30px] p-1.5",
        text: "px-0 py-[5px]",
      },
    },
    compoundVariants: [
      {
        size: "icon",
        variant: "default",
        className: `border-transparent bg-transparent text-[#404a66] shadow-none ${hoverOutline}`,
      },
      {
        size: "icon",
        variant: "primary",
        className: `border-transparent bg-transparent text-blue-deep shadow-none ${hoverOutline}`,
      },
      {
        size: "icon",
        variant: "subtle-danger",
        className: `border-transparent bg-transparent text-[#b75b53] shadow-none ${hoverOutline}`,
      },
      {
        size: "icon",
        variant: "stop",
        className: `border-transparent bg-transparent text-[#a54e42] shadow-none ${hoverOutline}`,
      },
      {
        size: "icon",
        variant: "muted-icon",
        className: `border-transparent bg-transparent text-muted shadow-none aria-expanded:text-blue-deep ${hoverOutline}`,
      },
    ],
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export type ButtonProps = ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
    icon?: IconName;
    loading?: boolean;
  };

export function Button({
  asChild = false,
  icon,
  loading = false,
  disabled = false,
  size = "default",
  variant = "default",
  type = "button",
  className,
  children,
  ...props
}: ButtonProps) {
  const Comp = asChild ? Slot : "button";
  const iconName = loading ? "loader" : icon;
  const busyState = loading || Boolean(props["aria-busy"]);
  const isDisabled = disabled || loading;

  if (asChild) {
    return (
      <Comp
        data-slot="button"
        {...props}
        aria-disabled={isDisabled || undefined}
        data-disabled={isDisabled ? "true" : undefined}
        aria-busy={busyState || undefined}
        data-loading={busyState ? "true" : undefined}
        className={cn(buttonVariants({ variant, size }), className)}
      >
        {children}
      </Comp>
    );
  }

  return (
    <Comp
      data-slot="button"
      type={type}
      {...props}
      disabled={isDisabled}
      aria-busy={busyState || undefined}
      data-loading={busyState ? "true" : undefined}
      className={cn(buttonVariants({ variant, size }), className)}
    >
      {iconName && (
        <Icon
          name={iconName}
          size={15}
          className={loading ? "animate-spin" : undefined}
        />
      )}
      {children}
    </Comp>
  );
}
