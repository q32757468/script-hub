import { Icon } from "../ui";
import type { Page } from "../../lib/appUtils";

const NAV_ITEMS = [
  { id: "tasks", label: "任务" },
  { id: "links", label: "快捷链接" },
  { id: "files", label: "导入文件" },
] as const;

export function Sidebar({
  page,
  tasksCount,
  linksCount,
  totalActive,
  hasUpdate,
  inert,
  onSelectPage,
}: {
  page: Page;
  tasksCount: number;
  linksCount: number;
  totalActive: number;
  hasUpdate: boolean;
  inert: boolean;
  onSelectPage: (next: Page) => void;
}) {
  return (
    <aside className="sidebar" inert={inert}>
      <div className="brand" data-tauri-drag-region>
        <span className="brand-icon">
          <Icon name="terminal" size={24} />
        </span>
        <div>
          Script Hub<small>本机任务工作台</small>
        </div>
      </div>
      <div className="nav-caption">工作空间</div>
      <nav>
        {NAV_ITEMS.map(({ id, label }) => (
          <button
            key={id}
            className={page === id ? "nav-item selected" : "nav-item"}
            onClick={() => onSelectPage(id)}
          >
            <Icon name={id} />
            <span>{label}</span>
            {id === "tasks" && <b>{tasksCount}</b>}
            {id === "links" && <b>{linksCount}</b>}
          </button>
        ))}
      </nav>
      <div className="sidebar-bottom">
        <div className="local-state">
          <span className="live-dot" />
          <span className="muted">{totalActive} 个运行实例</span>
        </div>
        <button
          className={page === "settings" ? "nav-item selected" : "nav-item"}
          onClick={() => onSelectPage("settings")}
        >
          <Icon name="settings" />
          <span>设置</span>
          {hasUpdate && <b>新版</b>}
        </button>
      </div>
    </aside>
  );
}
