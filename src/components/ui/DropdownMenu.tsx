import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Button, type ButtonProps } from "./Button";
import { Icon, type IconName } from "./Icon";
import { classes } from "./classNames";

export type DropdownMenuItem = {
  id: string;
  label: string;
  icon?: IconName;
  variant?: "default" | "primary" | "stop";
  disabled?: boolean;
  onSelect: () => void;
};

export type DropdownMenuProps = {
  label: string;
  items: DropdownMenuItem[];
  disabled?: boolean;
  active?: boolean;
  variant?: ButtonProps["variant"];
  align?: "left" | "right";
  className?: string;
};

/**
 * Portaled action dropdown menu that renders outside overflow-clipped containers
 * and handles outside-click / Escape dismissal without closing an enclosing Modal.
 */
export function DropdownMenu({
  label,
  items,
  disabled = false,
  active = true,
  variant = "default",
  align = "right",
  className,
}: DropdownMenuProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const openFocusTarget = useRef<"first" | "last" | null>(null);
  const menuId = useId();
  const visible = open && !disabled && active;

  useEffect(() => {
    if (disabled || !active) setOpen(false);
  }, [disabled, active]);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    const menu = menuRef.current;
    if (!trigger || !menu) return;
    const rect = trigger.getBoundingClientRect();
    const menuWidth = menu.offsetWidth;
    const menuHeight = menu.offsetHeight;
    const gap = 6;
    const margin = 8;
    const spaceAbove = rect.top - margin;
    const spaceBelow = window.innerHeight - rect.bottom - margin;
    const openUpward =
      spaceAbove >= menuHeight + gap || spaceAbove >= spaceBelow;
    const top = openUpward
      ? Math.max(margin, rect.top - gap - menuHeight)
      : Math.min(window.innerHeight - margin - menuHeight, rect.bottom + gap);
    const preferredLeft =
      align === "right" ? rect.right - menuWidth : rect.left;
    const left = Math.max(
      margin,
      Math.min(window.innerWidth - margin - menuWidth, preferredLeft),
    );
    menu.style.top = `${Math.round(top)}px`;
    menu.style.left = `${Math.round(left)}px`;
    menu.dataset.placement = openUpward ? "top" : "bottom";
  }, [align]);

  useLayoutEffect(() => {
    if (!visible) return;
    updatePosition();
    const menu = menuRef.current;
    if (menu && openFocusTarget.current) {
      const enabled = Array.from(
        menu.querySelectorAll<HTMLButtonElement>(
          '[role="menuitem"]:not(:disabled)',
        ),
      );
      const target =
        openFocusTarget.current === "last"
          ? enabled[enabled.length - 1]
          : enabled[0];
      target?.focus();
    }
    openFocusTarget.current = null;
  }, [visible, updatePosition, items]);

  useEffect(() => {
    if (!visible) return;
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [visible, updatePosition]);

  useEffect(() => {
    if (!visible) return;

    function handleMouseDown(event: MouseEvent) {
      const target = event.target as Node | null;
      if (!target) return;
      if (
        menuRef.current?.contains(target) ||
        triggerRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
      // Clicking the modal backdrop should only dismiss the dropdown, not close the Modal.
      if (!(target instanceof Element && target.closest(".modal"))) {
        event.stopPropagation();
        event.stopImmediatePropagation();
        triggerRef.current?.focus({ preventScroll: true });
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        setOpen(false);
        triggerRef.current?.focus({ preventScroll: true });
        return;
      }
      if (event.key === "Tab") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus({ preventScroll: true });
        return;
      }
      const menu = menuRef.current;
      if (!menu) return;
      const enabled = Array.from(
        menu.querySelectorAll<HTMLButtonElement>(
          '[role="menuitem"]:not(:disabled)',
        ),
      );
      if (!enabled.length) return;
      const current = enabled.indexOf(
        document.activeElement as HTMLButtonElement,
      );
      if (event.key === "ArrowDown") {
        event.preventDefault();
        const next = current < 0 ? 0 : (current + 1) % enabled.length;
        enabled[next]?.focus();
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        const prev =
          current < 0
            ? enabled.length - 1
            : (current - 1 + enabled.length) % enabled.length;
        enabled[prev]?.focus();
      } else if (event.key === "Home") {
        event.preventDefault();
        enabled[0]?.focus();
      } else if (event.key === "End") {
        event.preventDefault();
        enabled[enabled.length - 1]?.focus();
      }
    }

    document.addEventListener("mousedown", handleMouseDown, true);
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown, true);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [visible]);

  return (
    <>
      <Button
        ref={triggerRef}
        type="button"
        variant={variant}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={visible}
        aria-controls={visible ? menuId : undefined}
        className={classes("dropdown-trigger", className)}
        onClick={() => {
          openFocusTarget.current = null;
          setOpen((previous) => !previous);
        }}
        onKeyDown={(event) => {
          if (disabled) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            openFocusTarget.current =
              event.key === "ArrowUp" ? "last" : "first";
            setOpen(true);
          }
        }}
      >
        <span>{label}</span>
        <Icon name="chevron-down" size={14} />
      </Button>
      {visible &&
        createPortal(
          <div
            ref={menuRef}
            id={menuId}
            role="menu"
            aria-label={label}
            className="dropdown-menu"
            data-align={align}
          >
            {items.map((item) => (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                disabled={item.disabled}
                className={classes(
                  "dropdown-item",
                  item.variant && item.variant !== "default"
                    ? `dropdown-item-${item.variant}`
                    : undefined,
                )}
                onClick={() => {
                  if (item.disabled) return;
                  setOpen(false);
                  triggerRef.current?.focus({ preventScroll: true });
                  item.onSelect();
                }}
              >
                {item.icon && <Icon name={item.icon} size={15} />}
                <span>{item.label}</span>
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
