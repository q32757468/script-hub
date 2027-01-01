import { useEffect, useRef } from "react";
import { desktop } from "../../api";
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogTitle,
  Input,
} from "../ui";
import { validateLinkInput, type Link } from "../../domain";

export function LinkModal({
  open,
  linkDraft,
  links,
  configError,
  linkDirty,
  submitAttempted,
  busy,
  busyAction,
  onChangeDraft,
  onSubmitAttempted,
  onSave,
  onClose,
  onExited,
}: {
  open: boolean;
  linkDraft: Link | null;
  links: Link[];
  configError: string | null;
  linkDirty: boolean;
  submitAttempted: boolean;
  busy: boolean;
  busyAction: string | null;
  onChangeDraft: (next: Link) => void;
  onSubmitAttempted: (value: boolean) => void;
  onSave: (normalized: Link) => void;
  onClose: () => void;
  onExited: () => void;
}) {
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
        exitedRef.current();
      },
      reduced ? 0 : 240,
    );
    return () => window.clearTimeout(timer);
  }, [open]);

  const existingLink = linkDraft
    ? links.find((item) => item.id === linkDraft.id)
    : undefined;
  const linkValidation = linkDraft
    ? validateLinkInput(linkDraft.name, linkDraft.url)
    : null;
  const linkSaveNoop =
    !!existingLink &&
    !!linkDraft &&
    existingLink.name === linkDraft.name.trim() &&
    existingLink.url === linkDraft.url.trim() &&
    existingLink.showInTray === linkDraft.showInTray;
  const showLinkNameError =
    !!linkDraft &&
    (submitAttempted || linkDraft.name.length > 0) &&
    !!linkValidation?.nameError;
  const showLinkUrlError =
    !!linkDraft &&
    (submitAttempted || linkDraft.url.length > 0) &&
    !!linkValidation?.urlError;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent
        className="link-modal"
        onInteractOutside={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          onClose();
        }}
      >
        {linkDraft && (
          <>
            <div className="link-modal-header">
              <div>
                <div className="eyebrow">QUICK LINK</div>
                <DialogTitle id="link-dialog-title">
                  {existingLink ? "编辑快捷链接" : "新增快捷链接"}
                </DialogTitle>
              </div>
              <Button
                icon="close"
                size="icon"
                variant="muted-icon"
                aria-label="关闭弹窗"
                disabled={busy}
                onClick={onClose}
              />
            </div>
            <form
              className="link-modal-form"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                const normalized: Link = {
                  ...linkDraft,
                  name: linkDraft.name.trim(),
                  url: linkDraft.url.trim(),
                };
                const check = validateLinkInput(
                  normalized.name,
                  normalized.url,
                );
                if (check.nameError || check.urlError) {
                  onSubmitAttempted(true);
                  return;
                }
                if (linkSaveNoop) return;
                onSave(normalized);
              }}
            >
              <label className="field">
                <span>
                  名称 <b>*</b>
                </span>
                <Input
                  autoFocus
                  value={linkDraft.name}
                  placeholder="例如：本地后台"
                  aria-invalid={showLinkNameError || undefined}
                  aria-describedby={
                    showLinkNameError ? "link-name-error" : undefined
                  }
                  onChange={(e) =>
                    onChangeDraft({ ...linkDraft, name: e.target.value })
                  }
                />
              </label>
              {showLinkNameError && (
                <p id="link-name-error" className="inline-error">
                  {linkValidation?.nameError}
                </p>
              )}
              <label className="field">
                <span>
                  URL <b>*</b>
                </span>
                <Input
                  type="text"
                  inputMode="url"
                  value={linkDraft.url}
                  placeholder="http://localhost:3000 或 https://example.com"
                  aria-invalid={showLinkUrlError || undefined}
                  aria-describedby={
                    showLinkUrlError ? "link-url-error" : undefined
                  }
                  onChange={(e) =>
                    onChangeDraft({ ...linkDraft, url: e.target.value })
                  }
                />
              </label>
              {showLinkUrlError && (
                <p id="link-url-error" className="inline-error">
                  {linkValidation?.urlError}
                </p>
              )}
              {linkValidation?.hasCredentials && !linkValidation.urlError && (
                <p className="link-modal-warning">
                  注意：URL 中包含账号密码，将以明文保存在本地 config.json 中。
                </p>
              )}
              <label className="check-field">
                <Checkbox
                  checked={linkDraft.showInTray}
                  onCheckedChange={(checked) =>
                    onChangeDraft({
                      ...linkDraft,
                      showInTray: checked === true,
                    })
                  }
                />
                在系统托盘菜单中显示
              </label>
              <div className="link-modal-footer">
                <Button type="button" disabled={busy} onClick={onClose}>
                  取消
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  loading={busyAction === "save-link"}
                  disabled={
                    busy ||
                    !desktop ||
                    !!configError ||
                    (!!existingLink && (!linkDirty || linkSaveNoop))
                  }
                >
                  保存
                </Button>
              </div>
            </form>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
