import { call, desktop } from "../../api";
import { Button, message } from "../ui";
import { UpdateProgressBar } from "../UpdateProgressBar";
import type { Snapshot, UpdateInfo, UpdateProgress } from "../../domain";
import type { Confirmation, Page, UpdateStatus } from "../../lib/appUtils";

export function AppBanners({
  data,
  busy,
  isSettingsPage,
  updateStatus,
  updateInfo,
  updateProgress,
  updateDismissed,
  setUpdateDismissed,
  setPage,
  requestInstallUpdate,
  refresh,
  loadTaskNull,
  reload,
  setConfirm,
  work,
}: {
  data: Snapshot;
  busy: boolean;
  isSettingsPage: boolean;
  updateStatus: UpdateStatus;
  updateInfo: UpdateInfo | null;
  updateProgress: UpdateProgress | null;
  updateDismissed: boolean;
  setUpdateDismissed: (value: boolean) => void;
  setPage: (page: Page) => void;
  requestInstallUpdate: () => void;
  refresh: () => Promise<Snapshot>;
  loadTaskNull: () => void;
  reload: () => void;
  setConfirm: (confirmation: Confirmation | null) => void;
  work: (action: () => Promise<void>, actionKey?: string) => Promise<void>;
}) {
  return (
    <>
      {!desktop && (
        <div className="banner info">
          当前为浏览器界面预览。运行、文件和配置管理请使用桌面应用：
          <code>pnpm tauri dev</code>
        </div>
      )}
      {(data.configError || data.runtimeError) && (
        <div className="banner danger">
          <strong>
            {data.configError ? "配置未加载" : "运行管理需要处理"}
          </strong>
          <span>{data.configError ?? data.runtimeError}</span>
          {data.configError && (
            <div className="button-row">
              <Button
                disabled={busy}
                onClick={() =>
                  void work(async () => {
                    await call("recover_config", { backup: true });
                    await refresh();
                    message.success("已恢复有效备份配置。");
                  })
                }
              >
                恢复有效备份
              </Button>
              <Button
                disabled={busy}
                onClick={() =>
                  setConfirm({
                    title: "新建配置？",
                    body: "损坏的原配置会另存保留，当前配置将重置为空。",
                    label: "新建空配置",
                    action: () =>
                      void work(async () => {
                        await call("recover_config", { backup: false });
                        await refresh();
                        loadTaskNull();
                        message.success("已新建空配置。");
                      }),
                  })
                }
              >
                新建空配置
              </Button>
              <Button onClick={reload}>重试加载</Button>
            </div>
          )}
        </div>
      )}
      {data.runs
        .filter((r) => r.status === "abnormal")
        .map((r) => (
          <div className="banner danger" key={r.id}>
            <strong>需要核查的运行实例：{r.taskName}</strong>
            <span>{r.message ?? "请确认旧实例结束后再运行。"}</span>
            <div className="button-row">
              <Button
                disabled={busy}
                onClick={() =>
                  void work(async () => {
                    await call("cleanup_run", {
                      runId: r.id,
                      terminate: false,
                    });
                    await refresh();
                    message.success("已完成运行实例核查。");
                  })
                }
              >
                重新核查
              </Button>
              <Button
                disabled={busy}
                onClick={() =>
                  setConfirm({
                    title: "清理遗留运行实例？",
                    body: `将结束「${r.taskName}」仍存活的受管进程，并核查结束状态。`,
                    label: "清理并核查",
                    action: () =>
                      void work(async () => {
                        await call("cleanup_run", {
                          runId: r.id,
                          terminate: true,
                        });
                        await refresh();
                        message.success("已清理并重新核查运行实例。");
                      }),
                  })
                }
              >
                清理并核查
              </Button>
            </div>
          </div>
        ))}
      {data.appError && <div className="banner info">{data.appError}</div>}
      {!isSettingsPage &&
        updateInfo &&
        (!updateDismissed || updateStatus === "installing") && (
          <div className="banner info update-banner">
            <div className="update-banner-body">
              <strong>
                发现新版本 v{updateInfo.version}（当前 v
                {updateInfo.currentVersion}）
              </strong>
              {updateStatus === "installing" ? (
                <UpdateProgressBar progress={updateProgress} />
              ) : (
                <span>
                  {updateInfo.notes?.trim()
                    ? updateInfo.notes.trim().split(/\r?\n/)[0]
                    : "来自 GitHub Release 的签名更新包已就绪，点击即可自动下载并安装。"}
                </span>
              )}
            </div>
            <div className="button-row">
              <Button
                variant="primary"
                loading={updateStatus === "installing"}
                disabled={!desktop || updateStatus === "checking"}
                onClick={requestInstallUpdate}
              >
                {updateStatus === "installing" ? "正在更新…" : "立即更新"}
              </Button>
              {updateStatus !== "installing" && (
                <>
                  <Button onClick={() => setPage("settings")}>查看详情</Button>
                  <Button
                    size="icon"
                    icon="close"
                    aria-label="暂不提示"
                    title="暂不提示"
                    onClick={() => setUpdateDismissed(true)}
                  />
                </>
              )}
            </div>
          </div>
        )}
    </>
  );
}
