export type Variable = { value: string | null; allowEmpty: boolean };
export type Part =
  | { kind: "program" | "text"; value: string }
  | { kind: "file"; file_id: string };
export type Command =
  { mode: "direct"; text: string } | { mode: "composed"; parts: Part[] };
export type Task = {
  id: string;
  name: string;
  command: Command;
  workingDirectory: string;
  environment: Record<string, string>;
  variables: Record<string, Variable>;
  autoStart: boolean;
};
export type ImportedFile = { id: string; name: string };
export type Link = {
  id: string;
  name: string;
  url: string;
  showInTray: boolean;
};
export type Config = {
  version: number;
  settings: { launchAtLogin: boolean; lightweightMode: boolean };
  tasks: Task[];
  links: Link[];
};
export type Preview = {
  command: string;
  workingDirectory: string;
  environment: Record<string, string>;
  variableNames: string[];
};
export type Run = {
  id: string;
  taskId: string;
  taskName: string;
  snapshot: Task;
  preview: Omit<Preview, "variableNames">;
  status: string;
  startedAt: number;
  endedAt: number | null;
  exitCode: number | null;
  pid: number | null;
  message: string | null;
  truncated: boolean;
};
export type Snapshot = {
  config: Config;
  files: ImportedFile[];
  configError: string | null;
  runtimeError: string | null;
  appError: string | null;
  root: string;
  runs: Run[];
};
export type UpdateInfo = {
  currentVersion: string;
  version: string;
  date: string | null;
  notes: string | null;
};
export type UpdateProgress = {
  stage: "downloading" | "verifying" | "stopping" | "installing";
  downloaded: number;
  total: number | null;
};
export type Output = { stream: "stdout" | "stderr"; text: string; at: number };
export const active = (status?: string) =>
  ["starting", "running", "stopping", "abnormal"].includes(status ?? "");
export const statusText: Record<string, string> = {
  starting: "正在启动",
  running: "运行中",
  stopping: "正在停止",
  abnormal: "需要核查",
  succeeded: "已完成",
  failed: "运行失败",
  stopped: "已停止",
  interrupted: "已中断",
  idle: "未运行",
};
export function variableNames(task: Task): string[] {
  const texts = [task.workingDirectory, ...Object.values(task.environment)];
  if (task.command.mode === "direct") texts.push(task.command.text);
  else
    for (const part of task.command.parts)
      if (part.kind !== "file") texts.push(part.value);
  const names = new Set<string>();
  for (const text of texts) {
    for (const match of text.matchAll(
      /\$\$\{[A-Za-z_][A-Za-z_0-9]*\}|\$\{([A-Za-z_][A-Za-z_0-9]*)\}/g,
    )) {
      if (match[1]) names.add(match[1]);
    }
  }
  return [...names].sort();
}
export function reorderItems<T extends { id: string }>(
  items: T[],
  activeId: string,
  overId: string,
): T[] {
  if (activeId === overId) return items;
  const from = items.findIndex((item) => item.id === activeId);
  const to = items.findIndex((item) => item.id === overId);
  if (from < 0 || to < 0) return items;
  const next = [...items];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

export function reorderTasks(
  tasks: Task[],
  activeId: string,
  overId: string,
): Task[] {
  return reorderItems(tasks, activeId, overId);
}

export function reorderLinks(
  links: Link[],
  activeId: string,
  overId: string,
): Link[] {
  return reorderItems(links, activeId, overId);
}

const RESERVED_TAURI_HOSTS = [
  "tauri.localhost",
  "ipc.localhost",
  "asset.localhost",
];

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

export function isReservedTauriHost(host: string): boolean {
  const normalized = host.replace(/\.+$/, "").toLowerCase();
  return RESERVED_TAURI_HOSTS.some(
    (reserved) =>
      normalized === reserved || normalized.endsWith(`.${reserved}`),
  );
}

export function validateLinkInput(
  name: string,
  rawUrl: string,
): {
  nameError: string | null;
  urlError: string | null;
  hasCredentials: boolean;
} {
  const trimmedName = name.trim();
  let nameError: string | null = null;
  if (!trimmedName) nameError = "请输入链接名称";
  else if (hasControlChar(name)) nameError = "链接名称不能包含控制字符";

  const trimmedUrl = rawUrl.trim();
  let urlError: string | null = null;
  let hasCredentials = false;
  if (!trimmedUrl) {
    urlError = "请输入链接 URL";
  } else if (hasControlChar(trimmedUrl)) {
    urlError = "URL 不能包含控制字符";
  } else {
    try {
      const parsed = new URL(trimmedUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        urlError = "仅支持 http:// 或 https:// 协议";
      } else if (!parsed.hostname) {
        urlError = "URL 缺少有效主机名";
      } else if (isReservedTauriHost(parsed.hostname)) {
        urlError = "不能指向应用内部保留地址";
      } else {
        hasCredentials = Boolean(parsed.username || parsed.password);
      }
    } catch {
      urlError = "URL 格式无效，请填写完整的 http:// 或 https:// 地址";
    }
  }
  return { nameError, urlError, hasCredentials };
}

export function normalizeTask(task: Task): Task {
  return {
    ...task,
    variables: Object.fromEntries(
      variableNames(task).map((name) => [
        name,
        task.variables[name] ?? { value: null, allowEmpty: false },
      ]),
    ),
  };
}
export function duration(run: Run, now = Date.now()): string {
  const s = Math.max(
    0,
    Math.floor(((run.endedAt ?? now) - run.startedAt) / 1000),
  );
  return s < 60
    ? `${s} 秒`
    : s < 3600
      ? `${Math.floor(s / 60)} 分 ${s % 60} 秒`
      : `${Math.floor(s / 3600)} 时 ${Math.floor(s / 60) % 60} 分`;
}
export const dateTime = (t: number) =>
  new Date(t).toLocaleString("zh-CN", { hour12: false });

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return unit === 0
    ? `${Math.round(value)} B`
    : `${value.toFixed(1)} ${units[unit]}`;
}

export function updateProgressPercent(
  progress: UpdateProgress | null,
): number | null {
  if (!progress) return null;
  if (progress.stage !== "downloading") return 100;
  if (!progress.total || progress.total <= 0) return null;
  return Math.min(
    100,
    Math.round((progress.downloaded / progress.total) * 100),
  );
}

export function updateStageText(progress: UpdateProgress | null): string {
  if (!progress) return "准备更新…";
  switch (progress.stage) {
    case "downloading": {
      const percent = updateProgressPercent(progress);
      if (percent !== null && progress.total) {
        return `正在下载安装包 ${percent}%（${formatBytes(progress.downloaded)} / ${formatBytes(progress.total)}）`;
      }
      return progress.downloaded > 0
        ? `正在下载安装包（${formatBytes(progress.downloaded)}）…`
        : "正在连接下载服务器…";
    }
    case "verifying":
      return "正在校验更新包签名…";
    case "stopping":
      return "正在停止运行中的任务…";
    case "installing":
      return "正在启动安装程序并重启…";
  }
}

export function isWindowsRoot(root: string): boolean {
  return root.includes("\\") || /^[A-Za-z]:/.test(root);
}

export function sameFileId(root: string, a: string, b: string): boolean {
  return isWindowsRoot(root) ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export function findImportedFile(
  root: string,
  files: ImportedFile[],
  fileId: string,
): ImportedFile | undefined {
  if (!fileId) return undefined;
  return files.find((f) => sameFileId(root, f.id, fileId));
}

export function missingTaskFiles(
  root: string,
  task: Task,
  files: ImportedFile[],
): string[] {
  if (task.command.mode !== "composed") return [];
  const seen = new Set<string>();
  const missing: string[] = [];
  for (const part of task.command.parts) {
    if (part.kind !== "file" || !part.file_id) continue;
    if (findImportedFile(root, files, part.file_id)) continue;
    const key = isWindowsRoot(root) ? part.file_id.toLowerCase() : part.file_id;
    if (seen.has(key)) continue;
    seen.add(key);
    missing.push(part.file_id);
  }
  return missing;
}

export function defaultWorkspacePath(root: string, taskId: string): string {
  const separator = root.includes("\\") ? "\\" : "/";
  const trimmed = root.replace(/[\\/]+$/, "");
  return `${trimmed}${separator}workspaces${separator}${taskId}`;
}

export function sameWorkspacePath(root: string, a: string, b: string): boolean {
  const windows = isWindowsRoot(root);
  const normalize = (value: string) => {
    const unified = value.trim().replace(/[\\/]+/g, "/");
    const trimmed =
      unified === "/" || /^[A-Za-z]:\/$/.test(unified)
        ? unified
        : unified.replace(/\/+$/, "");
    return windows ? trimmed.toLowerCase() : trimmed;
  };
  return normalize(a) === normalize(b);
}

export type WorkspaceDeleteOutcome = "unsaved" | "delete" | "shared" | "custom";

export function classifyTaskWorkspaceDeletion(
  root: string,
  tasks: Task[],
  taskId: string,
  runs: Run[] = [],
): { outcome: WorkspaceDeleteOutcome; defaultWorkspace: string } {
  const defaultWorkspace = defaultWorkspacePath(root, taskId);
  const saved = tasks.find((t) => t.id === taskId);
  if (!saved) return { outcome: "unsaved", defaultWorkspace };
  if (!sameWorkspacePath(root, saved.workingDirectory, defaultWorkspace))
    return { outcome: "custom", defaultWorkspace };
  const shared =
    tasks.some(
      (t) =>
        t.id !== saved.id &&
        sameWorkspacePath(root, t.workingDirectory, defaultWorkspace),
    ) ||
    runs.some(
      (r) =>
        active(r.status) &&
        (sameWorkspacePath(
          root,
          r.snapshot.workingDirectory,
          defaultWorkspace,
        ) ||
          sameWorkspacePath(
            root,
            r.preview.workingDirectory,
            defaultWorkspace,
          )),
    );
  return { outcome: shared ? "shared" : "delete", defaultWorkspace };
}

export function parseOutput(raw: string): Output[] {
  return raw
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      try {
        const entry = JSON.parse(line);
        if (
          (entry.stream === "stdout" || entry.stream === "stderr") &&
          typeof entry.text === "string" &&
          typeof entry.at === "number"
        )
          return entry as Output;
      } catch {
        /* A crash can leave a partial final record. Keep the other records readable. */
      }
      return {
        stream: "stderr",
        text: "[一段输出日志不完整或已损坏]\n",
        at: Date.now(),
      };
    });
}
