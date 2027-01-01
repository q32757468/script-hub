import { useEffect, useRef } from "react";
import { Dialog, DialogContent } from "../ui";
import { TaskEditor } from "./TaskEditor";
import { TaskLogsPanel } from "./TaskLogsPanel";
import type { Preview, Run, Snapshot, Task } from "../../domain";
import type { Confirmation } from "../../lib/appUtils";

export function TaskModal({
  taskDialog,
  selected,
  data,
  draft,
  dirty,
  taskRuns,
  running,
  preview,
  previewError,
  busy,
  busyAction,
  active,
  onChangeDraft,
  onSaveAndClose,
  onTaskAction,
  onChooseDirectory,
  onClose,
  onExited,
  onConfirm,
  refresh,
  work,
}: {
  taskDialog: "edit" | "logs" | null;
  selected: string | null;
  data: Snapshot;
  draft: Task | null;
  dirty: boolean;
  taskRuns: Run[];
  running: Run | undefined;
  preview: Preview | null;
  previewError: string;
  busy: boolean;
  busyAction: string | null;
  active: boolean;
  onChangeDraft: (next: Task) => void;
  onSaveAndClose: () => Promise<void>;
  onTaskAction: (action: "start" | "stop" | "restart") => Promise<void>;
  onChooseDirectory: () => Promise<void>;
  onClose: () => void;
  onExited: () => void;
  onConfirm: (confirmation: Confirmation | null) => void;
  refresh: () => Promise<Snapshot>;
  work: (action: () => Promise<void>, actionKey?: string) => Promise<void>;
}) {
  const open = !!taskDialog;
  const lastDialogRef = useRef<"edit" | "logs" | null>(taskDialog);
  if (taskDialog) lastDialogRef.current = taskDialog;
  const shownDialog = taskDialog ?? lastDialogRef.current;

  const exitedRef = useRef(onExited);
  exitedRef.current = onExited;
  const hadOpenRef = useRef(open);

  useEffect(() => {
    if (open) {
      hadOpenRef.current = true;
      return;
    }
    if (!hadOpenRef.current) return;
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    const timer = window.setTimeout(
      () => {
        hadOpenRef.current = false;
        lastDialogRef.current = null;
        exitedRef.current();
      },
      reduced ? 0 : 240,
    );
    return () => window.clearTimeout(timer);
  }, [open]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent
        showCloseButton
        closeDisabled={busy}
        overlayClassName="task-dialog-backdrop"
        className={`task-modal ${shownDialog === "logs" ? "logs-modal" : "editor-modal"}`}
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          onClose();
        }}
        onPointerDownOutside={(event) => {
          event.preventDefault();
          const target = event.target;
          if (
            target instanceof Element &&
            target.closest("[data-sonner-toaster]")
          )
            return;
          onClose();
        }}
      >
        {shownDialog === "edit" && draft && (
          <TaskEditor
            data={data}
            draft={draft}
            dirty={dirty}
            running={running}
            preview={preview}
            previewError={previewError}
            busy={busy}
            busyAction={busyAction}
            active={active}
            onChangeDraft={onChangeDraft}
            onSaveAndClose={onSaveAndClose}
            onTaskAction={onTaskAction}
            onChooseDirectory={onChooseDirectory}
            onClose={onClose}
            onConfirm={onConfirm}
            work={work}
          />
        )}
        {shownDialog === "logs" && (
          <TaskLogsPanel
            key={selected ?? "none"}
            taskId={selected}
            draft={draft}
            taskRuns={taskRuns}
            running={running}
            busy={busy}
            busyAction={busyAction}
            refresh={refresh}
            onConfirm={onConfirm}
            work={work}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
