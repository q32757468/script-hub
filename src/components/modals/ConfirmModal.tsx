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
import type { Confirmation } from "../../lib/appUtils";

export function ConfirmModal({
  confirm,
  onClose,
  onConfirm,
}: {
  confirm: Confirmation | null;
  onClose: () => void;
  onConfirm: (action: () => void) => void;
}) {
  const lastConfirmRef = useRef<Confirmation | null>(confirm);
  if (confirm) lastConfirmRef.current = confirm;
  const shown = confirm ?? lastConfirmRef.current;

  useEffect(() => {
    if (confirm) return;
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    const timer = window.setTimeout(
      () => {
        lastConfirmRef.current = null;
      },
      reduced ? 0 : 240,
    );
    return () => window.clearTimeout(timer);
  }, [confirm]);

  return (
    <AlertDialog
      open={!!confirm}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <AlertDialogContent
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          onClose();
        }}
      >
        {shown && (
          <>
            <AlertDialogHeader>
              <AlertDialogTitle>{shown.title}</AlertDialogTitle>
              <AlertDialogDescription>{shown.body}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <Button autoFocus onClick={onClose}>
                取消
              </Button>
              <Button variant="primary" onClick={() => onConfirm(shown.action)}>
                {shown.label ?? "继续"}
              </Button>
            </AlertDialogFooter>
          </>
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
}
