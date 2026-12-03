import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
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
  dividerBefore?: boolean;
  onSelect: () => void;
};

export type ContextMenuPosition = {
  x: number;
  y: number;
};

export type ContextMenuProps = {
  position: ContextMenuPosition | null;
  items: DropdownMenuItem[];
  label?: string;
  onClose: () => void;
};

function handleMenuKeyNavigation(
  menu: HTMLDivElement | null,
  event: KeyboardEvent,
  onDismiss: () => void,
) {
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    onDismiss();
    return;
  }
  if (event.key === "Tab") {
    event.preventDefault();
    event.stopPropagation();
    onDismiss();
    return;
  }
  if (!menu) return;
  const enabled = Array.from(
    menu.querySelectorAll<HTMLButtonElement>(
      '[role="menuitem"]:not(:disabled)',
    ),
  );
  if (!enabled.length) return;
  const current = enabled.indexOf(document.activeElement as HTMLButtonElement);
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

function renderMenuItems(
  items: DropdownMenuItem[],
  onActivate: (item: DropdownMenuItem) => void,
) {
  return items.map((item, index) => (
    <Fragment key={item.id}>
      {item.dividerBefore && index > 0 && (
        <div role="separator" className="dropdown-separator" />
      )}
      <button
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
          onActivate(item);
        }}
      >
        {item.icon && <Icon name={item.icon} size={15} />}
        <span>{item.label}</span>
      </button>
    </Fragment>
  ));
}

export type DropdownMenuProps = {
  label: string;
  items: DropdownMenuItem[];
  disabled?: boolean;
  active?: boolean;
  variant?: ButtonProps["variant"];
  align?: "left" | "right";
  className?: string;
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
  items: DropdownMenuItem[];
  menuLabel?: string;
  triggerAriaLabel?: string;
  menuDisabled?: boolean;
  active?: boolean;
  align?: "left" | "right";
  className?: string;
};

function useDropdownController({
  items,
  disabled,
  active,
  align,
}: {
  items: DropdownMenuItem[];
  disabled: boolean;
  active: boolean;
  align: "left" | "right";
}) {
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
      handleMenuKeyNavigation(menuRef.current, event, () => {
        setOpen(false);
        triggerRef.current?.focus({ preventScroll: true });
      });
    }

    document.addEventListener("mousedown", handleMouseDown, true);
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown, true);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [visible]);

  const triggerProps = {
    ref: triggerRef,
    type: "button" as const,
    disabled,
    "aria-haspopup": "menu" as const,
    "aria-expanded": visible,
    "aria-controls": visible ? menuId : undefined,
    onClick: () => {
      openFocusTarget.current = null;
      setOpen((previous) => !previous);
    },
    onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => {
      if (disabled) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        openFocusTarget.current = event.key === "ArrowUp" ? "last" : "first";
        setOpen(true);
      }
    },
  };

  function renderMenu(ariaLabel: string) {
    if (!visible) return null;
    return createPortal(
      <div
        ref={menuRef}
        id={menuId}
        role="menu"
        aria-label={ariaLabel}
        className="dropdown-menu"
        data-align={align}
      >
        {renderMenuItems(items, (item) => {
          setOpen(false);
          triggerRef.current?.focus({ preventScroll: true });
          item.onSelect();
        })}
      </div>,
      document.body,
    );
  }

  return { triggerProps, renderMenu };
}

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
  const { triggerProps, renderMenu } = useDropdownController({
    items,
    disabled,
    active,
    align,
  });

  return (
    <>
      <Button
        {...triggerProps}
        variant={variant}
        className={classes("dropdown-trigger", className)}
      >
        <span>{label}</span>
        <Icon name="chevron-down" size={14} />
      </Button>
      {renderMenu(label)}
    </>
  );
}

/**
 * Split action button with a direct primary action on the left and a portaled
 * secondary menu trigger on the right.
 */
export function SplitButton({
  primaryAction,
  items,
  menuLabel = "更多操作",
  triggerAriaLabel = "展开更多操作",
  menuDisabled = false,
  active = true,
  align = "right",
  className,
}: SplitButtonProps) {
  const variant = primaryAction.variant ?? "primary";
  const loading = !!primaryAction.loading;
  const arrowDisabled =
    menuDisabled ||
    loading ||
    items.length === 0 ||
    (!!primaryAction.disabled && items.every((item) => item.disabled));
  const { triggerProps, renderMenu } = useDropdownController({
    items,
    disabled: arrowDisabled,
    active,
    align,
  });

  return (
    <div
      className={classes("split-button", `split-button-${variant}`, className)}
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
        <Button
          {...triggerProps}
          variant={variant}
          aria-label={triggerAriaLabel}
          aria-busy={loading || undefined}
          className={classes(
            "dropdown-trigger split-button-arrow rounded-l-none px-[7px] shadow-none enabled:active:translate-y-0",
            variant !== "primary" ? "-ml-px" : undefined,
          )}
        >
          <Icon name="chevron-down" size={14} />
        </Button>
      )}
      {renderMenu(menuLabel)}
    </div>
  );
}

/**
 * Portaled pointer/keyboard context menu anchored to viewport coordinates.
 */
export function ContextMenu({
  position,
  items,
  label = "上下文菜单",
  onClose,
}: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const visible = !!position && items.length > 0;

  useLayoutEffect(() => {
    if (!visible || !position) return;
    const menu = menuRef.current;
    if (!menu) return;
    const margin = 8;
    const menuWidth = menu.offsetWidth;
    const menuHeight = menu.offsetHeight;
    const alignRight = position.x + menuWidth + margin > window.innerWidth;
    const openUpward = position.y + menuHeight + margin > window.innerHeight;
    const rawLeft = alignRight ? position.x - menuWidth : position.x;
    const rawTop = openUpward ? position.y - menuHeight : position.y;
    const left = Math.max(
      margin,
      Math.min(window.innerWidth - margin - menuWidth, rawLeft),
    );
    const top = Math.max(
      margin,
      Math.min(window.innerHeight - margin - menuHeight, rawTop),
    );
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
    menu.dataset.align = alignRight ? "right" : "left";
    menu.dataset.placement = openUpward ? "top" : "bottom";
  }, [visible, position, items]);

  useEffect(() => {
    if (!visible) return;
    menuRef.current?.focus({ preventScroll: true });

    function handleMouseDown(event: MouseEvent) {
      const target = event.target as Node | null;
      if (target && menuRef.current?.contains(target)) return;
      onCloseRef.current();
    }

    function handleKeyDown(event: KeyboardEvent) {
      handleMenuKeyNavigation(menuRef.current, event, () =>
        onCloseRef.current(),
      );
    }

    function handleDismiss() {
      onCloseRef.current();
    }

    function handleScroll(event: Event) {
      const target = event.target as Node | null;
      if (target && menuRef.current?.contains(target)) return;
      onCloseRef.current();
    }

    document.addEventListener("mousedown", handleMouseDown, true);
    document.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("resize", handleDismiss);
    window.addEventListener("blur", handleDismiss);
    window.addEventListener("scroll", handleScroll, true);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown, true);
      document.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("resize", handleDismiss);
      window.removeEventListener("blur", handleDismiss);
      window.removeEventListener("scroll", handleScroll, true);
    };
  }, [visible]);

  if (!visible) return null;

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={label}
      tabIndex={-1}
      className="dropdown-menu context-menu"
      onContextMenu={(event) => event.preventDefault()}
    >
      {renderMenuItems(items, (item) => {
        onCloseRef.current();
        item.onSelect();
      })}
    </div>,
    document.body,
  );
}
