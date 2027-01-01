import { Fragment, useEffect, useState, type ReactNode } from "react";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  restrictToParentElement,
  restrictToVerticalAxis,
} from "@dnd-kit/modifiers";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { cn } from "@/lib/utils";
import { reorderItems } from "../../domain";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "./context-menu";
import { Icon, type IconName } from "./Icon";
import type { ActionMenuItem } from "./SplitButton";

export type SortableItem = {
  id: string;
  name: string;
};

export type SortableListProps<T extends SortableItem> = {
  items: T[];
  filter?: (item: T) => boolean;
  itemLabel: string;
  listLabel: string;
  reorderEnabled: boolean;
  onReorder: (nextItems: T[]) => Promise<void> | void;
  onDragStart?: () => void;
  empty?: ReactNode;
  noMatch?: ReactNode;
  renderItem: (
    item: T,
    meta: { reorderEnabled: boolean; anyDragging: boolean },
  ) => ReactNode;
};

export function SortableList<T extends SortableItem>({
  items,
  filter,
  itemLabel,
  listLabel,
  reorderEnabled,
  onReorder,
  onDragStart,
  empty,
  noMatch,
  renderItem,
}: SortableListProps<T>) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [pendingOrder, setPendingOrder] = useState<string[] | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 4 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  useEffect(() => {
    if (!draggingId) return;
    document.body.classList.add("task-dragging");
    return () => {
      document.body.classList.remove("task-dragging");
    };
  }, [draggingId]);

  const orderedItems = pendingOrder
    ? (() => {
        const byId = new Map(items.map((item) => [item.id, item]));
        const ordered = pendingOrder
          .map((id) => byId.get(id))
          .filter((item): item is T => !!item);
        const seen = new Set(ordered.map((item) => item.id));
        const extras = items.filter((item) => !seen.has(item.id));
        return [...ordered, ...extras];
      })()
    : items;
  const visibleItems = filter ? orderedItems.filter(filter) : orderedItems;
  const anyDragging = draggingId !== null;

  const announcements: Announcements = {
    onDragStart({ active: dragged }) {
      const item = orderedItems.find((entry) => entry.id === dragged.id);
      return item ? `已拾取${itemLabel}「${item.name}」` : undefined;
    },
    onDragOver({ active: dragged, over }) {
      if (!over) return undefined;
      const item = orderedItems.find((entry) => entry.id === dragged.id);
      const index = orderedItems.findIndex((entry) => entry.id === over.id);
      return item && index >= 0
        ? `${itemLabel}「${item.name}」移动到第 ${index + 1} 位`
        : undefined;
    },
    onDragEnd({ active: dragged, over }) {
      const item = orderedItems.find((entry) => entry.id === dragged.id);
      if (!item) return undefined;
      if (!over) return `已取消移动${itemLabel}「${item.name}」`;
      const index = orderedItems.findIndex((entry) => entry.id === over.id);
      return index >= 0
        ? `${itemLabel}「${item.name}」已放置在第 ${index + 1} 位`
        : undefined;
    },
    onDragCancel({ active: dragged }) {
      const item = orderedItems.find((entry) => entry.id === dragged.id);
      return item ? `已取消移动${itemLabel}「${item.name}」` : undefined;
    },
  };

  const handleDragStart = (event: DragStartEvent) => {
    onDragStart?.();
    setDraggingId(String(event.active.id));
  };

  const handleDragCancel = () => {
    setDraggingId(null);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setDraggingId(null);
    const { active: dragged, over } = event;
    if (!reorderEnabled || !over || dragged.id === over.id) return;
    const nextItems = reorderItems(
      orderedItems,
      String(dragged.id),
      String(over.id),
    );
    if (nextItems === orderedItems) return;
    setPendingOrder(nextItems.map((item) => item.id));
    void Promise.resolve(onReorder(nextItems)).finally(() => {
      setPendingOrder(null);
    });
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[restrictToVerticalAxis, restrictToParentElement]}
      accessibility={{
        screenReaderInstructions: {
          draggable: `按空格或回车键拾取${itemLabel}，使用上下方向键调整顺序，再次按空格或回车键放置，按 Esc 取消。`,
        },
        announcements,
      }}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={handleDragCancel}
    >
      <SortableContext
        items={visibleItems.map((item) => item.id)}
        strategy={verticalListSortingStrategy}
      >
        <div
          className="task-rows"
          role="list"
          aria-label={listLabel}
          data-any-dragging={anyDragging ? "true" : undefined}
        >
          {visibleItems.map((item) =>
            renderItem(item, { reorderEnabled, anyDragging }),
          )}
          {orderedItems.length === 0 && empty}
          {orderedItems.length > 0 && visibleItems.length === 0 && noMatch}
        </div>
      </SortableContext>
    </DndContext>
  );
}

export type SortableRowProps = {
  id: string;
  name: string;
  icon: IconName;
  dragTitle: string;
  className?: string;
  reorderEnabled: boolean;
  contextMenuDisabled?: boolean;
  contextMenuItems?: ActionMenuItem[];
  contextMenuLabel?: string;
  titleAddon?: ReactNode;
  subtitle?: ReactNode;
  contentAddon?: ReactNode;
  middle?: ReactNode;
  actions: ReactNode;
};

export function SortableRow({
  id,
  name,
  icon,
  dragTitle,
  className,
  reorderEnabled,
  contextMenuDisabled = false,
  contextMenuItems,
  contextMenuLabel,
  titleAddon,
  subtitle,
  contentAddon,
  middle,
  actions,
}: SortableRowProps) {
  const [contextOpen, setContextOpen] = useState(false);
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id, disabled: !reorderEnabled });

  const hasContextMenu = !!contextMenuItems && contextMenuItems.length > 0;
  const menuDisabled = contextMenuDisabled || isDragging || !hasContextMenu;

  const row = (
    <div
      ref={setNodeRef}
      className={cn("task-row", className)}
      role="listitem"
      data-context-open={contextOpen && !menuDisabled ? "true" : undefined}
      data-reorderable={reorderEnabled ? "true" : undefined}
      data-dragging={isDragging ? "true" : undefined}
      style={{
        transform: CSS.Translate.toString(transform),
        transition,
      }}
      onKeyDown={(event) => {
        if (menuDisabled || event.defaultPrevented) return;
        if (
          event.key === "ContextMenu" ||
          (event.shiftKey && event.key === "F10")
        ) {
          event.preventDefault();
          const rect = event.currentTarget.getBoundingClientRect();
          event.currentTarget.dispatchEvent(
            new MouseEvent("contextmenu", {
              bubbles: true,
              cancelable: true,
              clientX: rect.left + rect.width * 0.6,
              clientY: rect.top + rect.height / 2,
            }),
          );
        }
      }}
    >
      <div className="task-row-content">
        <div className="task-row-main">
          <div className="task-row-top">
            {reorderEnabled ? (
              <button
                type="button"
                className="task-symbol task-drag-handle"
                title={dragTitle}
                {...attributes}
                {...listeners}
                aria-label={`拖动排序 ${name}`}
              >
                <Icon
                  name={icon}
                  size={16}
                  className="task-symbol-icon task-symbol-terminal"
                />
                <Icon
                  name="sort-vertical"
                  size={16}
                  className="task-symbol-icon task-symbol-drag"
                />
              </button>
            ) : (
              <span className="task-symbol">
                <Icon name={icon} size={16} />
              </span>
            )}
            <strong>{name}</strong>
            {titleAddon}
          </div>
          {subtitle}
        </div>
        {contentAddon}
      </div>
      {middle}
      <div className="task-row-actions button-row">{actions}</div>
    </div>
  );

  if (!hasContextMenu) return row;

  return (
    <ContextMenu onOpenChange={setContextOpen}>
      <ContextMenuTrigger asChild disabled={menuDisabled}>
        {row}
      </ContextMenuTrigger>
      <ContextMenuContent aria-label={contextMenuLabel ?? `${name} 操作菜单`}>
        {contextMenuItems.map((item, index) => (
          <Fragment key={item.id}>
            {item.dividerBefore && index > 0 && <ContextMenuSeparator />}
            <ContextMenuItem
              variant={item.variant}
              disabled={item.disabled}
              onSelect={item.onSelect}
            >
              {item.icon && <Icon name={item.icon} size={15} />}
              <span>{item.label}</span>
            </ContextMenuItem>
          </Fragment>
        ))}
      </ContextMenuContent>
    </ContextMenu>
  );
}
