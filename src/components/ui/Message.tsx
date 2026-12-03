import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icon";
import { classes } from "./classNames";

export type MessageType = "success" | "error" | "info" | "warning";

export type MessageOptions = {
  key?: string;
  duration?: number;
};

type MessageRecord = {
  id: string;
  key?: string;
  type: MessageType;
  content: string;
  duration: number;
  closing: boolean;
  version: number;
};

const EXIT_DURATION = 180;
const MAX_MESSAGES = 5;

let sequence = 0;
let store: MessageRecord[] = [];
const listeners = new Set<(items: MessageRecord[]) => void>();

function emit() {
  const snapshot = [...store];
  for (const listener of listeners) listener(snapshot);
}

function defaultDuration(type: MessageType): number {
  return type === "error" ? 4500 : 3000;
}

function openMessage(
  type: MessageType,
  content: string,
  options?: MessageOptions,
): string {
  const duration = options?.duration ?? defaultDuration(type);
  const key = options?.key;
  if (key) {
    const existingIndex = store.findIndex(
      (item) => item.key === key && !item.closing,
    );
    if (existingIndex >= 0) {
      const existing = store[existingIndex];
      store[existingIndex] = {
        ...existing,
        type,
        content,
        duration,
        version: existing.version + 1,
      };
      emit();
      return existing.id;
    }
  }

  const id = key ?? `msg-${++sequence}`;
  const next: MessageRecord = {
    id,
    key,
    type,
    content,
    duration,
    closing: false,
    version: 0,
  };
  store = [...store, next];
  const active = store.filter((item) => !item.closing);
  if (active.length > MAX_MESSAGES) {
    const oldest = active[0];
    store = store.map((item) =>
      item.id === oldest.id ? { ...item, closing: true } : item,
    );
  }
  emit();
  return id;
}

function dismissMessage(id: string) {
  let changed = false;
  store = store.map((item) => {
    if (item.id === id && !item.closing) {
      changed = true;
      return { ...item, closing: true };
    }
    return item;
  });
  if (changed) emit();
}

function removeMessage(id: string) {
  const next = store.filter((item) => item.id !== id);
  if (next.length !== store.length) {
    store = next;
    emit();
  }
}

export const message = {
  success: (content: string, options?: MessageOptions) =>
    openMessage("success", content, options),
  error: (content: string, options?: MessageOptions) =>
    openMessage("error", content, options),
  info: (content: string, options?: MessageOptions) =>
    openMessage("info", content, options),
  warning: (content: string, options?: MessageOptions) =>
    openMessage("warning", content, options),
  destroy: (key?: string) => {
    if (key) {
      store = store.map((item) =>
        item.key === key || item.id === key ? { ...item, closing: true } : item,
      );
      emit();
      return;
    }
    store = [];
    emit();
  },
};

function MessageStatusIcon({ type }: { type: MessageType }) {
  return (
    <span
      className={classes("global-message-icon", `global-message-icon-${type}`)}
      aria-hidden="true"
    >
      <svg
        width="11"
        height="11"
        viewBox="0 0 12 12"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {type === "success" && <path d="m2.5 6.2 2.3 2.3 4.7-5" />}
        {type === "error" && <path d="m3 3 6 6M9 3 3 9" />}
        {type === "warning" && (
          <>
            <path d="M6 2.8v3.9" />
            <circle cx="6" cy="9.1" r="0.6" fill="currentColor" stroke="none" />
          </>
        )}
        {type === "info" && (
          <>
            <path d="M6 5.2v4" />
            <circle cx="6" cy="3.1" r="0.6" fill="currentColor" stroke="none" />
          </>
        )}
      </svg>
    </span>
  );
}

function MessagePill({ item }: { item: MessageRecord }) {
  const [paused, setPaused] = useState(false);
  const remainingRef = useRef(item.duration);
  const startedAtRef = useRef(0);

  useEffect(() => {
    remainingRef.current = item.duration;
  }, [item.duration, item.version]);

  useEffect(() => {
    if (item.closing) {
      const reduced = window.matchMedia(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      const timer = window.setTimeout(
        () => removeMessage(item.id),
        reduced ? 0 : EXIT_DURATION,
      );
      return () => window.clearTimeout(timer);
    }
    if (item.duration <= 0 || paused) return;

    const remaining = Math.max(0, remainingRef.current);
    startedAtRef.current = Date.now();
    const timer = window.setTimeout(() => dismissMessage(item.id), remaining);
    return () => {
      window.clearTimeout(timer);
      const elapsed = Date.now() - startedAtRef.current;
      remainingRef.current = Math.max(0, remainingRef.current - elapsed);
    };
  }, [item.id, item.closing, item.duration, item.version, paused]);

  const isAlert = item.type === "error";

  return (
    <div
      role={isAlert ? "alert" : "status"}
      aria-live={isAlert ? "assertive" : "polite"}
      className={classes("global-message", `global-message-${item.type}`)}
      data-state={item.closing ? "closed" : "open"}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <MessageStatusIcon type={item.type} />
      <span className="global-message-text">{item.content}</span>
      {(isAlert || item.duration === 0) && (
        <button
          type="button"
          className="global-message-close"
          aria-label="关闭提示"
          onClick={() => dismissMessage(item.id)}
        >
          <Icon name="close" size={12} />
        </button>
      )}
    </div>
  );
}

/**
 * Portaled top-center global message host modeled after Ant Design's message
 * toast and styled for the Frosted Glass surface system.
 */
export function MessageHost() {
  const [items, setItems] = useState<MessageRecord[]>(() => [...store]);

  useEffect(() => {
    listeners.add(setItems);
    setItems([...store]);
    return () => {
      listeners.delete(setItems);
    };
  }, []);

  if (!items.length) return null;

  return createPortal(
    <div className="global-message-viewport" aria-label="全局提示">
      {items.map((item) => (
        <MessagePill key={item.id} item={item} />
      ))}
    </div>,
    document.body,
  );
}
