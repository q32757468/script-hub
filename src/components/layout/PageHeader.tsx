import { Button } from "../ui";
import type { Page } from "../../lib/appUtils";

const PAGE_META: Record<
  Page,
  { eyebrow: string; title: string; description: string }
> = {
  tasks: {
    eyebrow: "WORKSPACE",
    title: "让本机任务，井然有序。",
    description: "保存命令、管理运行，专注正在做的事。",
  },
  links: {
    eyebrow: "LINKS",
    title: "常用网页，一键直达。",
    description: "配置独立窗口打开的网址，也可放到托盘菜单随时唤起。",
  },
  files: {
    eyebrow: "FILES",
    title: "管理你的导入文件。",
    description: "直接管理 files 目录中的文件，支持导入或手动放入。",
  },
  settings: {
    eyebrow: "PREFERENCES",
    title: "按你的习惯工作。",
    description: "配置保存在用户主目录，随时可以直接编辑。",
  },
};

export function PageHeader({
  page,
  canCreateTask,
  canCreateLink,
  canImportFile,
  onNewTask,
  onNewLink,
  onImportFile,
}: {
  page: Page;
  canCreateTask: boolean;
  canCreateLink: boolean;
  canImportFile: boolean;
  onNewTask: () => void;
  onNewLink: () => void;
  onImportFile: () => void;
}) {
  const meta = PAGE_META[page];
  return (
    <header className="page-header" data-tauri-drag-region>
      <div>
        <div className="eyebrow">SCRIPT HUB / {meta.eyebrow}</div>
        <h1>{meta.title}</h1>
        <p>{meta.description}</p>
      </div>
      {page === "tasks" && (
        <Button
          icon="plus"
          variant="primary"
          size="page"
          disabled={!canCreateTask}
          onClick={onNewTask}
        >
          新增任务
        </Button>
      )}
      {page === "links" && (
        <Button
          icon="plus"
          variant="primary"
          size="page"
          disabled={!canCreateLink}
          onClick={onNewLink}
        >
          新增链接
        </Button>
      )}
      {page === "files" && (
        <Button
          icon="plus"
          variant="primary"
          size="page"
          disabled={!canImportFile}
          onClick={onImportFile}
        >
          导入文件
        </Button>
      )}
    </header>
  );
}
