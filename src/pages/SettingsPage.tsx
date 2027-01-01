import { call, desktop } from "../api";
import { Badge, Button, Card, Switch, message } from "../components/ui";
import { UpdateProgressBar } from "../components/UpdateProgressBar";
import {
  dateTime,
  type Config,
  type Snapshot,
  type UpdateInfo,
  type UpdateProgress,
} from "../domain";
import type { Confirmation, UpdateStatus } from "../lib/appUtils";

export function SettingsPage({
  data,
  totalActive,
  appVersion,
  updateStatus,
  updateInfo,
  updateError,
  updateProgress,
  checkedAt,
  persist,
  onOpenDirectory,
  onReload,
  onCheckForUpdates,
  onRequestInstallUpdate,
  onConfirm,
  work,
}: {
  data: Snapshot;
  totalActive: number;
  appVersion: string;
  updateStatus: UpdateStatus;
  updateInfo: UpdateInfo | null;
  updateError: string;
  updateProgress: UpdateProgress | null;
  checkedAt: number | null;
  persist: (config: Config, overwrite?: boolean) => Promise<void>;
  onOpenDirectory: (target: "root" | "files") => void;
  onReload: () => void;
  onCheckForUpdates: (silent?: boolean) => Promise<void>;
  onRequestInstallUpdate: () => void;
  onConfirm: (confirmation: Confirmation | null) => void;
  work: (action: () => Promise<void>, actionKey?: string) => Promise<void>;
}) {
  return (
    <div className="settings-grid">
      <Card className="settings-card">
        <h2>启动与常驻</h2>
        <label className="setting-row">
          <div>
            <strong>应用开机启动</strong>
            <p>
              {import.meta.env.DEV
                ? "开发模式已隔离：仅保存配置，不会写入或覆盖系统的开机启动项。"
                : "当前用户登录系统后隐藏到托盘，仍会触发任务自动启动。"}
            </p>
          </div>
          <Switch
            aria-label="应用开机启动"
            checked={data.config.settings.launchAtLogin}
            disabled={!desktop || !!data.configError}
            onCheckedChange={(launchAtLogin) => {
              void work(async () => {
                await persist({
                  ...data.config,
                  settings: {
                    ...data.config.settings,
                    launchAtLogin,
                  },
                });
                message.success(
                  launchAtLogin
                    ? "已开启应用开机启动。"
                    : "已关闭应用开机启动。",
                );
              }, "launchAtLogin");
            }}
          />
        </label>
        <label className="setting-row">
          <div>
            <strong>关闭窗口时隐藏到托盘</strong>
            <p>运行中的任务继续执行。明确退出会先停止所有受管进程。</p>
          </div>
          <Switch aria-label="关闭窗口时隐藏到托盘" checked disabled />
        </label>
        <label className="setting-row">
          <div>
            <strong>轻量模式</strong>
            <p>
              关闭窗口 1
              分钟后自动回收界面资源，再次打开时重新加载；后台运行中的任务不受影响。
            </p>
          </div>
          <Switch
            aria-label="轻量模式"
            checked={data.config.settings.lightweightMode}
            disabled={!desktop || !!data.configError}
            onCheckedChange={(lightweightMode) => {
              void work(async () => {
                await persist({
                  ...data.config,
                  settings: {
                    ...data.config.settings,
                    lightweightMode,
                  },
                });
                message.success(
                  lightweightMode ? "已开启轻量模式。" : "已关闭轻量模式。",
                );
              }, "lightweightMode");
            }}
          />
        </label>
        <Button
          variant="subtle-danger"
          className="settings-quit"
          disabled={!desktop}
          onClick={() =>
            onConfirm({
              title: "停止任务并退出？",
              body: "将先请求所有任务正常结束，最多等待 5 秒，再强制结束受管进程树。",
              label: "停止任务并退出",
              action: () =>
                void work(async () => {
                  await call("quit_app");
                }),
            })
          }
        >
          停止任务并退出软件
        </Button>
      </Card>
      <Card className="settings-card">
        <h2>配置与数据</h2>
        <label className="field">
          <span>数据根目录</span>
          <code className="path-box">{data.root}</code>
        </label>
        <p className="helper">
          配置为 config.json，上一个有效版本为
          config.backup.json。导入文件、任务工作目录和日志分别保存。
        </p>
        <div className="button-row">
          <Button
            icon="files"
            disabled={!desktop}
            onClick={() => onOpenDirectory("root")}
          >
            打开配置目录
          </Button>
          <Button
            icon="refresh"
            disabled={!desktop || totalActive > 0}
            onClick={onReload}
          >
            重新加载配置
          </Button>
        </div>
        <p className="helper">
          全部任务停止后才可重新加载；重新加载不会触发任务自动启动。
        </p>
      </Card>
      <Card className="settings-card">
        <h2>运行与历史</h2>
        <div className="setting-row">
          <span>每个任务保留的运行记录</span>
          <strong>20 次</strong>
        </div>
        <div className="setting-row">
          <span>每次运行的输出上限</span>
          <strong>10 MB</strong>
        </div>
        <div className="setting-row">
          <span>正常停止等待时间</span>
          <strong>5 秒</strong>
        </div>
        <p className="helper">
          不自动安装运行环境与依赖，不自动重启失败任务。任务启动失败的具体原因会保存在运行记录中。
        </p>
      </Card>
      <Card className="settings-card">
        <h2>版本与更新</h2>
        <div className="setting-row">
          <div>
            <strong>当前版本</strong>
            <p>从 GitHub Releases 检查并安装签名更新包。</p>
          </div>
          <div className="update-version-meta">
            <strong>{appVersion ? `v${appVersion}` : "读取中…"}</strong>
            {updateInfo && (
              <Badge status="info">v{updateInfo.version} 可用</Badge>
            )}
            {!updateInfo && updateStatus === "up-to-date" && (
              <Badge status="succeeded">已是最新</Badge>
            )}
          </div>
        </div>
        {updateInfo && (
          <div className="update-panel">
            <div className="update-panel-header">
              <strong>新版本 v{updateInfo.version}</strong>
              {updateInfo.date && (
                <span className="muted">
                  {Number.isNaN(Date.parse(updateInfo.date))
                    ? updateInfo.date
                    : dateTime(Date.parse(updateInfo.date))}
                </span>
              )}
            </div>
            {updateInfo.notes?.trim() && (
              <pre className="update-notes">{updateInfo.notes.trim()}</pre>
            )}
            {updateStatus === "installing" && (
              <UpdateProgressBar progress={updateProgress} />
            )}
          </div>
        )}
        {updateError && <p className="inline-error">{updateError}</p>}
        <div className="button-row">
          <Button
            icon="refresh"
            loading={updateStatus === "checking"}
            disabled={!desktop || updateStatus === "installing"}
            onClick={() => void onCheckForUpdates(false)}
          >
            {updateStatus === "checking" ? "正在检查…" : "检查更新"}
          </Button>
          {updateInfo && (
            <Button
              variant="primary"
              loading={updateStatus === "installing"}
              disabled={!desktop || updateStatus === "checking"}
              onClick={onRequestInstallUpdate}
            >
              {updateStatus === "installing" ? "正在更新…" : "下载并安装"}
            </Button>
          )}
        </div>
        <p className="helper">
          软件启动时会自动检查一次更新；安装前会先停止运行中的任务并重启软件。
          {checkedAt ? ` 上次检查：${dateTime(checkedAt)}` : ""}
        </p>
      </Card>
    </div>
  );
}
