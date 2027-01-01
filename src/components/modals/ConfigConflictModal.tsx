import { useEffect, useRef } from "react";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
} from "../ui";
import type { Config } from "../../domain";

export function ConfigConflictModal({
  pendingConfig,
  busy,
  busyAction,
  totalActive,
  onClose,
  onReload,
  onOverwrite,
}: {
  pendingConfig: Config | null;
  busy: boolean;
  busyAction: string | null;
  totalActive: number;
  onClose: () => void;
  onReload: () => void;
  onOverwrite: (config: Config) => void;
}) {
  const lastConfigRef = useRef<Config | null>(pendingConfig);
  if (pendingConfig) lastConfigRef.current = pendingConfig;
  const shown = pendingConfig ?? lastConfigRef.current;

  useEffect(() => {
    if (pendingConfig) return;
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    const timer = window.setTimeout(
      () => {
        lastConfigRef.current = null;
      },
      reduced ? 0 : 240,
    );
    return () => window.clearTimeout(timer);
  }, [pendingConfig]);

  return (
    <AlertDialog
      open={!!pendingConfig}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <AlertDialogContent
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          if (!busy) onClose();
        }}
      >
        {shown && (
          <>
            <AlertDialogHeader>
              <div className="eyebrow">CONFIGURATION CONFLICT</div>
              <AlertDialogTitle>配置已在外部修改</AlertDialogTitle>
              <AlertDialogDescription>
                保存已停止。你可以加载磁盘上的版本，或用本次准备保存的配置覆盖。覆盖前会备份磁盘版本。
              </AlertDialogDescription>
            </AlertDialogHeader>
            <p className="helper">加载磁盘版本需要先停止全部任务。</p>
            <AlertDialogFooter>
              <Button disabled={busy} onClick={onClose}>
                取消
              </Button>
              <Button
                loading={busyAction === "reload"}
                disabled={busy || totalActive > 0}
                onClick={onReload}
              >
                加载磁盘版本
              </Button>
              <Button
                variant="primary"
                loading={busyAction === "overwrite"}
                disabled={busy}
                onClick={() => onOverwrite(shown)}
              >
                备份并覆盖
              </Button>
            </AlertDialogFooter>
          </>
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
}
