import { call, desktop } from "../api";
import { Button, Card, Icon, message } from "../components/ui";
import { sameFileId, type Snapshot } from "../domain";
import type { Confirmation } from "../lib/appUtils";

export function FilesPage({
  data,
  busy,
  busyAction,
  refresh,
  onImportFile,
  onOpenDirectory,
  onConfirm,
  work,
}: {
  data: Snapshot;
  busy: boolean;
  busyAction: string | null;
  refresh: () => Promise<Snapshot>;
  onImportFile: () => Promise<void>;
  onOpenDirectory: (target: "root" | "files") => void;
  onConfirm: (confirmation: Confirmation | null) => void;
  work: (action: () => Promise<void>, actionKey?: string) => Promise<void>;
}) {
  return (
    <Card className="files-panel">
      <div className="section-title">
        <h2>
          导入文件 <span className="muted">{data.files.length}</span>
        </h2>
        <div className="button-row">
          <Button
            icon="refresh"
            loading={busyAction === "refreshFiles"}
            disabled={busy || !desktop}
            onClick={() =>
              void work(async () => {
                await refresh();
                message.success("已刷新文件列表。");
              }, "refreshFiles")
            }
          >
            刷新
          </Button>
          <Button
            icon="files"
            disabled={!desktop}
            onClick={() => onOpenDirectory("files")}
          >
            打开文件夹
          </Button>
        </div>
      </div>
      <p className="helper">
        仅读取 files
        目录第一层中的普通文件（以文件名作为唯一标识）；也可以直接将文件复制或移动到该文件夹后点击刷新。
      </p>
      {data.files.length ? (
        <div className="file-list">
          {data.files.map((file) => {
            const refs = data.config.tasks.filter(
              (t) =>
                t.command.mode === "composed" &&
                t.command.parts.some(
                  (p) =>
                    p.kind === "file" &&
                    sameFileId(data.root, p.file_id, file.id),
                ),
            );
            return (
              <div className="file-row" key={file.id}>
                <div className="file-icon">
                  <Icon name="files" size={22} />
                </div>
                <div className="file-info">
                  <strong>{file.name}</strong>
                  <span>
                    {refs.length
                      ? `引用任务：${refs.map((t) => t.name).join("、")}`
                      : "尚无任务引用"}
                  </span>
                </div>
                <div className="button-row">
                  <Button
                    icon="trash"
                    aria-label={`删除文件 ${file.name}`}
                    disabled={busy || !!data.configError || refs.length > 0}
                    onClick={() =>
                      onConfirm({
                        title: "删除导入文件？",
                        body: `将从 files 目录删除「${file.name}」。`,
                        label: "删除文件",
                        action: () =>
                          void work(async () => {
                            await call("delete_file", {
                              fileId: file.id,
                            });
                            await refresh();
                            message.success("文件已删除。");
                          }),
                      })
                    }
                  />
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="large-empty">
          <Icon name="files" size={40} />
          <h2>把文件放进工作空间</h2>
          <p>
            Python、JavaScript 或其他普通文件，可通过界面导入，或直接复制/移动到
            files 文件夹中。
          </p>
          <div className="button-row">
            <Button
              icon="plus"
              variant="primary"
              disabled={busy || !desktop || !!data.configError}
              onClick={() => void work(onImportFile)}
            >
              选择文件导入
            </Button>
            <Button
              icon="files"
              disabled={!desktop}
              onClick={() => onOpenDirectory("files")}
            >
              打开文件夹
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}
