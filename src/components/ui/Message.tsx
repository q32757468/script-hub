import { Toaster, toast } from "sonner";

export type MessageType = "success" | "error" | "info" | "warning";

export type MessageOptions = {
  key?: string;
  duration?: number;
};

function defaultDuration(type: MessageType): number {
  return type === "error" ? 4500 : 3000;
}

function openMessage(
  type: MessageType,
  content: string,
  options?: MessageOptions,
): string | number {
  const duration = options?.duration ?? defaultDuration(type);
  const toastOptions = {
    id: options?.key,
    duration: duration <= 0 ? Infinity : duration,
    closeButton: type === "error" || duration <= 0,
  };
  return toast[type](content, toastOptions);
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
  destroy: (key?: string) => toast.dismiss(key),
};

export function MessageHost() {
  return (
    <Toaster
      position="top-center"
      visibleToasts={5}
      offset={48}
      gap={8}
      toastOptions={{
        classNames: {
          toast: "sonner-toast",
          success: "sonner-toast-success",
          error: "sonner-toast-error",
          warning: "sonner-toast-warning",
          info: "sonner-toast-info",
          title: "sonner-toast-title",
          closeButton: "sonner-toast-close",
        },
      }}
    />
  );
}
