import { useCallback, useEffect, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { listen } from "@tauri-apps/api/event";
import { call, desktop, emptySnapshot } from "./api";
import {
  active,
  statusText,
  parseOutput,
  variableNames,
  normalizeTask,
  validateLinkInput,
  duration,
  dateTime,
  defaultWorkspacePath,
  sameWorkspacePath,
  sameFileId,
  findImportedFile,
  missingTaskFiles,
  classifyTaskWorkspaceDeletion,
  updateProgressPercent,
  updateStageText,
  type Config,
  type Link,
  type Task,
  type Part,
  type Preview,
  type Output,
  type Snapshot,
  type UpdateInfo,
  type UpdateProgress,
} from "./domain";
import {
  Badge,
  Button,
  Card,
  ContextMenu,
  Icon,
  MessageHost,
  MetricCard,
  Modal,
  SortableList,
  SortableRow,
  SplitButton,
  message,
  type ContextMenuPosition,
  type DropdownMenuItem,
  type IconName,
  type SplitButtonAction,
} from "./components/ui";
import { TitleBar } from "./components/TitleBar";

type Page = "tasks" | "links" | "files" | "settings";
type UpdateStatus =
  "idle" | "checking" | "available" | "up-to-date" | "error" | "installing";
type TaskActionKey = "save" | "start" | "stop" | "restart";
type TaskContextMenuState = ContextMenuPosition & { taskId: string };
type LinkContextMenuState = ContextMenuPosition & { linkId: string };
type Confirmation = {
  title: string;
  body: string;
  action: () => void;
  label?: string;
};
const clone = <T,>(value: T): T => structuredClone(value);
function formatError(error: unknown): string {
  if (error instanceof Error) return error.message || String(error);
  return String(error).replace(/^Error:\s*/, "");
}
function missingVariables(task: Task): string[] {
  return variableNames(task).filter(
    (name) => !task.variables[name]?.allowEmpty && !task.variables[name]?.value,
  );
}
function App() {
  const [data, setData] = useState<Snapshot>({
    ...emptySnapshot,
    root: desktop ? "" : emptySnapshot.root,
  });
  const [page, setPage] = useState<Page>("tasks");
  const isSettingsPage = page === "settings";
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<Task | null>(null);
  const [baseline, setBaseline] = useState("");
  const [taskDialog, setTaskDialog] = useState<"edit" | "logs" | null>(null);
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const searchToggleRef = useRef<HTMLButtonElement>(null);
  const [working, setWorking] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const busy = working && !isSettingsPage;
  const lastSnapshotErrorRef = useRef("");
  const lastOutputErrorRef = useRef("");
  const [pendingConfig, setPendingConfig] = useState<Config | null>(null);
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const [taskContextMenu, setTaskContextMenu] =
    useState<TaskContextMenuState | null>(null);
  const [linkDraft, setLinkDraft] = useState<Link | null>(null);
  const [linkBaseline, setLinkBaseline] = useState("");
  const [linkDialogOpen, setLinkDialogOpen] = useState(false);
  const [linkSubmitAttempted, setLinkSubmitAttempted] = useState(false);
  const [linkQuery, setLinkQuery] = useState("");
  const [linkSearchOpen, setLinkSearchOpen] = useState(false);
  const linkSearchToggleRef = useRef<HTMLButtonElement>(null);
  const [linkContextMenu, setLinkContextMenu] =
    useState<LinkContextMenuState | null>(null);
  const [previewResult, setPreview] = useState<Preview | null>(null);
  const [previewFor, setPreviewFor] = useState("");
  const [previewError, setPreviewError] = useState("");
  const [chosenRun, setChosenRun] = useState("");
  const [output, setOutput] = useState<Output[]>([]);
  const [filter, setFilter] = useState("all");
  const [follow, setFollow] = useState(true);
  const [clock, setClock] = useState(Date.now());
  const [appVersion, setAppVersion] = useState(desktop ? "" : "0.1.9");
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus>("idle");
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [updateError, setUpdateError] = useState("");
  const [updateProgress, setUpdateProgress] = useState<UpdateProgress | null>(
    null,
  );
  const [updateDismissed, setUpdateDismissed] = useState(false);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const updateBusyRef = useRef(false);
  const updateInfoRef = useRef<UpdateInfo | null>(null);
  const startupUpdateCheckedRef = useRef(false);
  const outputRef = useRef<HTMLDivElement>(null);
  updateInfoRef.current = updateInfo;
  const preview = previewFor === JSON.stringify(draft) ? previewResult : null;
  const dirty = !!draft && JSON.stringify(draft) !== baseline;
  const linkDirty = !!linkDraft && JSON.stringify(linkDraft) !== linkBaseline;
  const linkValidation = linkDraft
    ? validateLinkInput(linkDraft.name, linkDraft.url)
    : null;
  const taskRuns = data.runs.filter((r) => r.taskId === selected);
  const latest = taskRuns[0];
  const run = taskRuns.find((r) => r.id === chosenRun) ?? latest;
  const running = taskRuns.find((r) => active(r.status));
  const names = draft ? variableNames(draft) : [];
  const missing = draft ? missingVariables(draft) : [];
  const missingFiles = draft
    ? missingTaskFiles(data.root, draft, data.files)
    : [];
  const refresh = useCallback(async () => {
    if (!desktop) return emptySnapshot;
    const next = await call<Snapshot>("snapshot");
    setData((previous) => {
      const configIdentical =
        JSON.stringify(previous.config) === JSON.stringify(next.config);
      const filesIdentical =
        JSON.stringify(previous.files) === JSON.stringify(next.files);
      const runsIdentical =
        JSON.stringify(previous.runs) === JSON.stringify(next.runs);
      if (
        configIdentical &&
        filesIdentical &&
        runsIdentical &&
        previous.root === next.root &&
        previous.configError === next.configError &&
        previous.runtimeError === next.runtimeError &&
        previous.appError === next.appError
      ) {
        return previous;
      }
      return {
        ...next,
        config: configIdentical ? previous.config : next.config,
        files: filesIdentical ? previous.files : next.files,
        runs: runsIdentical ? previous.runs : next.runs,
      };
    });
    return next;
  }, []);
  const loadTask = (task: Task | null) => {
    setSelected(task?.id ?? null);
    setDraft(task ? clone(task) : null);
    setBaseline(task ? JSON.stringify(task) : "");
    setChosenRun("");
    setOutput([]);
  };
  const work = async (action: () => Promise<void>, actionKey = "default") => {
    if (!isSettingsPage) {
      setWorking(true);
      setBusyAction(actionKey);
    }
    try {
      await action();
    } catch (e) {
      if (String(e).includes("CONFIG_CONFLICT"))
        setPendingConfig((current) => current ?? clone(data.config));
      message.error(formatError(e));
    } finally {
      if (!isSettingsPage) {
        setWorking(false);
        setBusyAction(null);
      }
    }
  };
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        if (!disposed) {
          await refresh();
          lastSnapshotErrorRef.current = "";
        }
      } catch (e) {
        if (!disposed) {
          const text = formatError(e);
          if (text !== lastSnapshotErrorRef.current) {
            lastSnapshotErrorRef.current = text;
            message.error(text, { key: "snapshot-poll" });
          }
        }
      }
      if (!disposed) timer = setTimeout(poll, 1000);
    }
    void poll();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [refresh]);
  const checkForUpdates = useCallback(async (silent = false) => {
    if (!desktop || updateBusyRef.current) return;
    updateBusyRef.current = true;
    setUpdateStatus("checking");
    if (!silent) setUpdateError("");
    try {
      const next = await call<UpdateInfo | null>("check_update", {
        automatic: silent,
      });
      setCheckedAt(Date.now());
      setUpdateError("");
      if (next) {
        setUpdateInfo(next);
        setUpdateStatus("available");
        setUpdateDismissed(false);
        if (!silent) message.info(`发现新版本 v${next.version}`);
      } else {
        setUpdateInfo(null);
        setUpdateStatus("up-to-date");
        if (!silent) message.success("当前已是最新版本。");
      }
    } catch (e) {
      if (silent) {
        setUpdateStatus(updateInfoRef.current ? "available" : "idle");
      } else {
        const text = formatError(e);
        setUpdateError(text);
        setUpdateStatus(updateInfoRef.current ? "available" : "error");
        message.error(text);
      }
    } finally {
      updateBusyRef.current = false;
    }
  }, []);
  const installUpdate = useCallback(async () => {
    if (!desktop || updateBusyRef.current) return;
    updateBusyRef.current = true;
    setUpdateStatus("installing");
    setUpdateError("");
    setUpdateProgress({ stage: "downloading", downloaded: 0, total: null });
    try {
      await call("install_update");
    } catch (e) {
      const text = formatError(e);
      setUpdateError(text);
      setUpdateProgress(null);
      setUpdateStatus(updateInfoRef.current ? "available" : "error");
      message.error(text);
    } finally {
      updateBusyRef.current = false;
    }
  }, []);
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 1000);
    if (!desktop) return () => clearInterval(timer);
    const unlistenError = listen<string>("hub-error", (event) =>
      message.error(formatError(event.payload)),
    );
    const unlistenProgress = listen<UpdateProgress>(
      "update-progress",
      (event) => setUpdateProgress(event.payload),
    );
    return () => {
      clearInterval(timer);
      void unlistenError.then((fn) => fn());
      void unlistenProgress.then((fn) => fn());
    };
  }, []);
  useEffect(() => {
    if (!desktop || startupUpdateCheckedRef.current) return;
    startupUpdateCheckedRef.current = true;
    void getVersion()
      .then(setAppVersion)
      .catch(() => setAppVersion("0.1.9"));
    void checkForUpdates(true);
  }, [checkForUpdates]);
  useEffect(() => {
    if (!desktop || page !== "files") return;
    void refresh().catch((e) => {
      message.error(formatError(e), { key: "files-refresh" });
    });
  }, [page, refresh]);
  useEffect(() => {
    let disposed = false;
    setPreview(null);
    setPreviewError("");
    if (!draft || !desktop) return;
    const timer = setTimeout(() => {
      call<Preview>("preview_command", { task: normalizeTask(draft) })
        .then((p) => {
          if (!disposed) {
            setPreview(p);
            setPreviewFor(JSON.stringify(draft));
          }
        })
        .catch((e) => {
          if (!disposed) setPreviewError(String(e));
        });
    }, 180);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [draft, data.files]);
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    lastOutputErrorRef.current = "";
    setOutput([]);
    if (taskDialog !== "logs" || !run || !desktop) return;
    async function poll() {
      try {
        const raw = await call<string>("read_output", { runId: run!.id });
        if (!disposed) {
          lastOutputErrorRef.current = "";
          setOutput(parseOutput(raw));
        }
      } catch (e) {
        if (!disposed) {
          const text = formatError(e);
          if (text !== lastOutputErrorRef.current) {
            lastOutputErrorRef.current = text;
            message.error(text, { key: "output-poll" });
          }
        }
      }
      if (!disposed) timer = setTimeout(poll, 800);
    }
    void poll();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [run?.id, taskDialog]);
  useEffect(() => {
    if (follow && outputRef.current)
      outputRef.current.scrollTop = outputRef.current.scrollHeight;
  }, [output, follow]);
  useEffect(() => {
    if (
      page !== "tasks" ||
      busy ||
      taskDialog ||
      linkDialogOpen ||
      confirm ||
      pendingConfig
    )
      setTaskContextMenu(null);
  }, [page, busy, taskDialog, linkDialogOpen, confirm, pendingConfig]);
  useEffect(() => {
    if (
      page !== "links" ||
      busy ||
      taskDialog ||
      linkDialogOpen ||
      confirm ||
      pendingConfig
    )
      setLinkContextMenu(null);
  }, [page, busy, taskDialog, linkDialogOpen, confirm, pendingConfig]);
  function closeTaskDialog() {
    if (busy) return;
    guarded(() => setTaskDialog(null));
  }
  function closeLinkDialog() {
    if (busy) return;
    if (linkDirty) {
      setConfirm({
        title: "放弃未保存的修改？",
        body: "当前快捷链接的修改尚未保存，继续后会丢失这些修改。",
        action: () => {
          setLinkDialogOpen(false);
          setLinkSubmitAttempted(false);
          setLinkBaseline(linkDraft ? JSON.stringify(linkDraft) : "");
        },
        label: "放弃修改并继续",
      });
      return;
    }
    setLinkDialogOpen(false);
    setLinkSubmitAttempted(false);
  }
  const closeConfirm = useCallback(() => {
    setConfirm(null);
  }, []);
  const closePendingConfig = useCallback(() => {
    setPendingConfig(null);
  }, []);
  function openTaskDialog(task: Task, dialog: "edit" | "logs") {
    loadTask(task);
    setTaskDialog(dialog);
  }
  function guarded(action: () => void) {
    if (dirty)
      setConfirm({
        title: "放弃未保存的修改？",
        body: "当前任务的修改尚未保存，继续后会丢失这些修改。",
        action,
        label: "放弃修改并继续",
      });
    else action();
  }
  async function persist(config: Config, overwrite = false) {
    const removedSelected =
      !!selected &&
      data.config.tasks.some((t) => t.id === selected) &&
      !config.tasks.some((t) => t.id === selected);
    try {
      await call("save_config", { config, overwrite });
    } catch (e) {
      if (String(e).includes("CONFIG_CONFLICT")) {
        setPendingConfig(config);
      } else if (removedSelected) {
        const latest = await refresh();
        if (!latest.config.tasks.some((t) => t.id === selected)) {
          setTaskDialog(null);
          setPendingConfig(null);
        }
      }
      throw e;
    }
    await refresh();
  }
  async function saveTask(notify = true) {
    if (!draft) return;
    const task = normalizeTask(draft);
    const config = clone(data.config);
    const index = config.tasks.findIndex((t) => t.id === task.id);
    if (index < 0) config.tasks.push(task);
    else config.tasks[index] = task;
    await persist(config);
    setDraft(task);
    setBaseline(JSON.stringify(task));
    if (notify)
      message.success(
        running ? "已保存，将在下次运行时生效。" : "任务已保存。",
      );
  }
  function workspacePath(taskId: string) {
    return defaultWorkspacePath(data.root, taskId);
  }
  function newTask() {
    const id = crypto.randomUUID();
    const task: Task = {
      id,
      name: "",
      command: { mode: "direct", text: "" },
      workingDirectory: workspacePath(id),
      environment: {},
      variables: {},
      autoStart: false,
    };
    setPage("tasks");
    loadTask(task);
    setTaskDialog("edit");
  }
  async function duplicateTask(source: Task) {
    const task = normalizeTask(clone(source));
    task.id = crypto.randomUUID();
    task.name += "（副本）";
    task.autoStart = false;
    const oldDefault = workspacePath(source.id);
    if (sameWorkspacePath(data.root, task.workingDirectory, oldDefault))
      task.workingDirectory = workspacePath(task.id);
    await persist({ ...data.config, tasks: [...data.config.tasks, task] });
    message.success("已创建独立任务副本，任务自动启动默认关闭。");
  }
  function requestDeleteTask(task: Task) {
    const { outcome, defaultWorkspace } = classifyTaskWorkspaceDeletion(
      data.root,
      data.config.tasks,
      task.id,
      data.runs,
    );
    const bodyByOutcome = {
      unsaved: `将放弃「${task.name || "新任务"}」的未保存草稿，尚未写入配置或创建工作目录。`,
      delete: `将删除「${task.name}」的任务定义，并递归删除默认工作目录（${defaultWorkspace}）及其中全部文件；导入文件和运行历史会保留。`,
      shared: `将删除「${task.name}」的任务定义；因仍有其他任务使用该工作目录，工作目录、导入文件和运行历史均会保留。`,
      custom: `将删除「${task.name}」的任务定义，自定义工作目录、导入文件和运行历史会保留。`,
    };
    setConfirm({
      title: "删除此任务？",
      body: bodyByOutcome[outcome],
      label: "删除任务",
      action: () =>
        void work(async () => {
          await persist({
            ...data.config,
            tasks: data.config.tasks.filter((t) => t.id !== task.id),
          });
          if (selected === task.id) loadTask(null);
          message.success("任务已删除。");
        }, `row:${task.id}:delete`),
    });
  }
  async function runTaskFromList(
    task: Task,
    action: "start" | "stop" | "restart",
  ) {
    if (action !== "stop") {
      const missingVars = missingVariables(task);
      if (missingVars.length > 0) {
        openTaskDialog(task, "edit");
        message.warning(`请先填写输入变量：${missingVars.join("、")}`);
        return;
      }
    }
    await call("run_task", { taskId: task.id, action });
    await refresh();
    const successMessages: Record<"start" | "stop" | "restart", string> = {
      start: `任务「${task.name}」已启动。`,
      stop: `已发送停止请求：${task.name}。`,
      restart: `任务「${task.name}」已重启。`,
    };
    message.success(successMessages[action]);
  }
  async function taskAction(action: "start" | "stop" | "restart") {
    if (!draft) return;
    const savedBeforeRun = action !== "stop" && dirty;
    if (savedBeforeRun) await saveTask(false);
    await call("run_task", { taskId: draft.id, action });
    setChosenRun("");
    await refresh();
    const successMessages: Record<"start" | "stop" | "restart", string> = {
      start: savedBeforeRun ? "任务已保存并启动。" : "任务已启动。",
      stop: "已发送停止请求。",
      restart: savedBeforeRun ? "任务已保存并重启。" : "任务已重启。",
    };
    message.success(successMessages[action]);
  }
  async function chooseDirectory() {
    const path = await call<string | null>("choose_path", { directory: true });
    if (path && draft) setDraft({ ...draft, workingDirectory: path });
  }
  async function importFile() {
    const source = await call<string | null>("choose_path", {
      directory: false,
    });
    if (!source) return;
    try {
      await call("import_file", { source, overwrite: false });
      await refresh();
      message.success("文件已导入。");
    } catch (e) {
      const text = formatError(e);
      if (text.startsWith("FILE_EXISTS：")) {
        const existingName = text.slice("FILE_EXISTS：".length);
        setConfirm({
          title: "覆盖同名文件？",
          body: `files 目录中已存在「${existingName}」。继续导入将覆盖其内容，引用该文件名的任务将使用新内容。`,
          label: "覆盖文件",
          action: () =>
            void work(async () => {
              await call("import_file", {
                source,
                overwrite: true,
              });
              await refresh();
              message.success("已覆盖同名文件。");
            }),
        });
        return;
      }
      throw e;
    }
  }
  function updatePart(index: number, part: Part) {
    if (draft?.command.mode !== "composed") return;
    const parts = [...draft.command.parts];
    parts[index] = part;
    setDraft({ ...draft, command: { mode: "composed", parts } });
  }
  function movePart(index: number, direction: number) {
    if (draft?.command.mode !== "composed") return;
    const parts = [...draft.command.parts];
    [parts[index], parts[index + direction]] = [
      parts[index + direction],
      parts[index],
    ];
    setDraft({ ...draft, command: { mode: "composed", parts } });
  }
  const openDirectory = (target: "root" | "files" = "root") =>
    work(async () => {
      await call("open_directory", { target });
    });
  const reload = () =>
    work(async () => {
      await call("reload_config");
      const next = await refresh();
      loadTask(next.config.tasks.find((t) => t.id === selected) ?? null);
      if (linkDialogOpen && linkDraft) {
        const diskLink = next.config.links.find(
          (item) => item.id === linkDraft.id,
        );
        if (diskLink) {
          setLinkDraft(clone(diskLink));
          setLinkBaseline(JSON.stringify(diskLink));
        } else {
          setLinkDraft(null);
          setLinkBaseline("");
        }
        setLinkDialogOpen(false);
        setLinkSubmitAttempted(false);
      }
      setPendingConfig(null);
      message.success("已加载磁盘配置。任务自动启动不会再次触发。");
    }, "reload");
  const totalActive = data.runs.filter((r) => active(r.status)).length;
  const requestInstallUpdate = () => {
    if (totalActive > 0) {
      setConfirm({
        title: `安装 v${updateInfo?.version ?? ""} 更新？`,
        body: `当前仍有 ${totalActive} 个运行实例。下载并校验安装包后，将先停止全部受管任务，再自动安装并重启软件。`,
        label: "下载并安装",
        action: () => void installUpdate(),
      });
    } else {
      void installUpdate();
    }
  };
  const canCreateTask = desktop && !!data.root && !data.configError && !busy;
  const canCreateLink = desktop && !data.configError && !busy;
  function newLink() {
    const next: Link = {
      id: crypto.randomUUID(),
      name: "",
      url: "",
      showInTray: true,
    };
    setLinkDraft(next);
    setLinkBaseline(JSON.stringify(next));
    setLinkSubmitAttempted(false);
    setLinkDialogOpen(true);
  }
  function openLinkDialog(link: Link) {
    const copy = clone(link);
    setLinkDraft(copy);
    setLinkBaseline(JSON.stringify(copy));
    setLinkSubmitAttempted(false);
    setLinkDialogOpen(true);
  }
  const existingLink = linkDraft
    ? data.config.links.find((item) => item.id === linkDraft.id)
    : undefined;
  const linkSaveNoop =
    !!existingLink &&
    !!linkDraft &&
    existingLink.name === linkDraft.name.trim() &&
    existingLink.url === linkDraft.url.trim() &&
    existingLink.showInTray === linkDraft.showInTray;
  const showLinkNameError =
    !!linkDraft &&
    (linkSubmitAttempted || linkDraft.name.length > 0) &&
    !!linkValidation?.nameError;
  const showLinkUrlError =
    !!linkDraft &&
    (linkSubmitAttempted || linkDraft.url.length > 0) &&
    !!linkValidation?.urlError;
  async function saveLink(normalized: Link) {
    const config = clone(data.config);
    const index = config.links.findIndex((item) => item.id === normalized.id);
    if (index < 0) config.links.push(normalized);
    else config.links[index] = normalized;
    await persist(config);
    setLinkDraft(normalized);
    setLinkBaseline(JSON.stringify(normalized));
    setLinkSubmitAttempted(false);
    setLinkDialogOpen(false);
    message.success("快捷链接已保存。");
  }
  function requestDeleteLink(link: Link) {
    setConfirm({
      title: "删除快捷链接？",
      body: `将删除快捷链接「${link.name}」。若该链接的独立窗口正处于打开状态，也将一并关闭。`,
      label: "删除链接",
      action: () =>
        void work(async () => {
          const config = clone(data.config);
          config.links = config.links.filter((item) => item.id !== link.id);
          await persist(config);
          if (linkDraft?.id === link.id) {
            setLinkDialogOpen(false);
            setLinkDraft(null);
            setLinkBaseline("");
          }
          message.success("快捷链接已删除。");
        }, `link:${link.id}:delete`),
    });
  }
  const isNewTask =
    !!draft && !data.config.tasks.some((task) => task.id === draft.id);
  const saveDisabled = busy || !dirty || !!data.configError;
  const startDisabled =
    busy ||
    !draft?.name.trim() ||
    missing.length > 0 ||
    missingFiles.length > 0 ||
    !!previewError ||
    !preview?.command.trim() ||
    !!data.configError ||
    !!data.runtimeError;
  const stopDisabled =
    busy ||
    !running ||
    running.status === "stopping" ||
    running.status === "abnormal";
  const restartDisabled =
    busy ||
    !running ||
    missing.length > 0 ||
    missingFiles.length > 0 ||
    running.status === "abnormal";

  const taskActions: Record<
    TaskActionKey,
    {
      label: string;
      icon: IconName;
      variant: "primary" | "stop";
      disabled: boolean;
      onSelect: () => void;
    }
  > = {
    save: {
      label: "保存任务",
      icon: "check",
      variant: "primary",
      disabled: saveDisabled,
      onSelect: () =>
        void work(async () => {
          await saveTask();
          setTaskDialog(null);
        }, "save"),
    },
    start: {
      label: dirty ? "保存并启动" : "启动任务",
      icon: "play",
      variant: "primary",
      disabled: startDisabled,
      onSelect: () => void work(() => taskAction("start"), "start"),
    },
    stop: {
      label: running?.status === "stopping" ? "正在停止…" : "停止任务",
      icon: "stop",
      variant: "stop",
      disabled: stopDisabled,
      onSelect: () => void work(() => taskAction("stop"), "stop"),
    },
    restart: {
      label: dirty ? "保存并重启" : "重启",
      icon: "refresh",
      variant: "primary",
      disabled: restartDisabled,
      onSelect: () => void work(() => taskAction("restart"), "restart"),
    },
  };

  let preferredOrder: TaskActionKey[];
  if (isNewTask) {
    preferredOrder = ["save", "start"];
  } else if (running) {
    preferredOrder = dirty
      ? ["save", "restart", "stop"]
      : ["stop", "restart", "save"];
  } else {
    preferredOrder = dirty ? ["save", "start"] : ["start", "save"];
  }

  const defaultActionId =
    preferredOrder.find((id) => !taskActions[id].disabled) ?? preferredOrder[0];
  const menuActionIds = preferredOrder.filter((id) => id !== defaultActionId);

  const activeTaskActionId: TaskActionKey | null =
    busyAction === "save" ||
    busyAction === "start" ||
    busyAction === "stop" ||
    busyAction === "restart"
      ? busyAction
      : null;
  const shownPrimarySpec = taskActions[activeTaskActionId ?? defaultActionId];
  const splitPrimaryAction: SplitButtonAction | null = draft
    ? {
        label: shownPrimarySpec.label,
        icon: shownPrimarySpec.icon,
        variant: shownPrimarySpec.variant,
        disabled: shownPrimarySpec.disabled,
        loading: activeTaskActionId !== null,
        onClick: shownPrimarySpec.onSelect,
      }
    : null;
  const splitMenuItems: DropdownMenuItem[] = draft
    ? menuActionIds.map((id) => {
        const spec = taskActions[id];
        return {
          id,
          label: spec.label,
          icon: spec.icon,
          variant:
            id === "stop" ? "stop" : id === "start" ? "primary" : "default",
          disabled: spec.disabled,
          onSelect: spec.onSelect,
        };
      })
    : [];
  const contextTask = taskContextMenu
    ? (data.config.tasks.find((t) => t.id === taskContextMenu.taskId) ?? null)
    : null;
  const contextActiveRun = contextTask
    ? data.runs.find((r) => r.taskId === contextTask.id && active(r.status))
    : undefined;
  const contextMissing = contextTask ? missingVariables(contextTask) : [];
  const taskContextMenuItems: DropdownMenuItem[] = contextTask
    ? [
        ...(contextActiveRun
          ? [
              {
                id: "stop",
                label:
                  contextActiveRun.status === "stopping"
                    ? "正在停止…"
                    : "停止任务",
                icon: "stop" as const,
                variant: "stop" as const,
                disabled:
                  busy ||
                  !desktop ||
                  contextActiveRun.status === "stopping" ||
                  contextActiveRun.status === "abnormal",
                onSelect: () =>
                  void work(
                    () => runTaskFromList(contextTask, "stop"),
                    `row:${contextTask.id}:stop`,
                  ),
              },
              {
                id: "restart",
                label: "重启任务",
                icon: "refresh" as const,
                disabled:
                  busy ||
                  !desktop ||
                  contextMissing.length > 0 ||
                  contextActiveRun.status === "abnormal" ||
                  !!data.configError ||
                  !!data.runtimeError,
                onSelect: () =>
                  void work(
                    () => runTaskFromList(contextTask, "restart"),
                    `row:${contextTask.id}:restart`,
                  ),
              },
            ]
          : [
              {
                id: "start",
                label: "运行",
                icon: "play" as const,
                variant: "primary" as const,
                disabled:
                  busy || !desktop || !!data.configError || !!data.runtimeError,
                onSelect: () =>
                  void work(
                    () => runTaskFromList(contextTask, "start"),
                    `row:${contextTask.id}:start`,
                  ),
              },
            ]),
        {
          id: "edit",
          label: "编辑",
          icon: "edit",
          dividerBefore: true,
          disabled: busy,
          onSelect: () => openTaskDialog(contextTask, "edit"),
        },
        {
          id: "logs",
          label: "查看日志",
          icon: "terminal",
          disabled: busy,
          onSelect: () => openTaskDialog(contextTask, "logs"),
        },
        {
          id: "duplicate",
          label: "复制",
          icon: "copy",
          disabled: busy || !desktop || !!data.configError,
          onSelect: () =>
            void work(
              () => duplicateTask(contextTask),
              `row:${contextTask.id}:duplicate`,
            ),
        },
        {
          id: "delete",
          label: "删除",
          icon: "trash",
          variant: "stop",
          dividerBefore: true,
          disabled:
            busy || !desktop || !!contextActiveRun || !!data.configError,
          onSelect: () => requestDeleteTask(contextTask),
        },
      ]
    : [];

  const isFilteringTasks = query.length > 0;
  const canReorderTasks =
    desktop &&
    !busy &&
    !data.configError &&
    !taskDialog &&
    !confirm &&
    !pendingConfig &&
    !isFilteringTasks &&
    data.config.tasks.length > 1;
  const isFilteringLinks = linkQuery.trim().length > 0;
  const canReorderLinks =
    desktop &&
    !busy &&
    !data.configError &&
    !taskDialog &&
    !linkDialogOpen &&
    !confirm &&
    !pendingConfig &&
    !isFilteringLinks &&
    data.config.links.length > 1;
  const contextLink = linkContextMenu
    ? (data.config.links.find((item) => item.id === linkContextMenu.linkId) ??
      null)
    : null;
  const linkContextMenuItems: DropdownMenuItem[] = contextLink
    ? [
        {
          id: "open",
          label: "打开",
          icon: "arrow",
          variant: "primary",
          disabled: busy || !desktop || !!data.configError,
          onSelect: () =>
            void work(
              () => call("open_link", { linkId: contextLink.id }),
              `link:${contextLink.id}:open`,
            ),
        },
        {
          id: "open-external",
          label: "在系统浏览器打开",
          icon: "external-link",
          disabled: busy || !desktop || !!data.configError,
          onSelect: () =>
            void work(
              () => call("open_link_external", { linkId: contextLink.id }),
              `link:${contextLink.id}:external`,
            ),
        },
        {
          id: "edit",
          label: "编辑",
          icon: "edit",
          dividerBefore: true,
          disabled: busy || !desktop || !!data.configError,
          onSelect: () => openLinkDialog(contextLink),
        },
        {
          id: "delete",
          label: "删除",
          icon: "trash",
          variant: "stop",
          dividerBefore: true,
          disabled: busy || !desktop || !!data.configError,
          onSelect: () => requestDeleteLink(contextLink),
        },
      ]
    : [];

  const selectPage = (next: Page) =>
    guarded(() => {
      setPage(next);
      if (next !== "tasks") loadTask(null);
    });

  return (
    <div className="app-shell">
      <TitleBar />
      <div className="app-body">
        <aside
          className="sidebar"
          inert={!!taskDialog || linkDialogOpen || !!confirm || !!pendingConfig}
        >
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
            {(["tasks", "links", "files"] as const).map((p) => (
              <button
                key={p}
                className={page === p ? "nav-item selected" : "nav-item"}
                onClick={() => selectPage(p)}
              >
                <Icon name={p} />
                <span>
                  {{ tasks: "任务", links: "快捷链接", files: "导入文件" }[p]}
                </span>
                {p === "tasks" && <b>{data.config.tasks.length}</b>}
                {p === "links" && <b>{data.config.links.length}</b>}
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
              onClick={() => selectPage("settings")}
            >
              <Icon name="settings" />
              <span>设置</span>
              {updateInfo && <b>新版</b>}
            </button>
          </div>
        </aside>
        <main
          className="main-content"
          inert={!!taskDialog || linkDialogOpen || !!confirm || !!pendingConfig}
        >
          <header className="page-header" data-tauri-drag-region>
            <div>
              <div className="eyebrow">
                SCRIPT HUB /{" "}
                {
                  {
                    tasks: "WORKSPACE",
                    links: "LINKS",
                    files: "FILES",
                    settings: "PREFERENCES",
                  }[page]
                }
              </div>
              <h1>
                {
                  {
                    tasks: "让本机任务，井然有序。",
                    links: "常用网页，一键直达。",
                    files: "管理你的导入文件。",
                    settings: "按你的习惯工作。",
                  }[page]
                }
              </h1>
              <p>
                {
                  {
                    tasks: "保存命令、管理运行，专注正在做的事。",
                    links: "配置独立窗口打开的网址，也可放到托盘菜单随时唤起。",
                    files: "直接管理 files 目录中的文件，支持导入或手动放入。",
                    settings: "配置保存在用户主目录，随时可以直接编辑。",
                  }[page]
                }
              </p>
            </div>
            {page === "tasks" && (
              <Button
                icon="plus"
                variant="primary"
                size="page"
                disabled={!canCreateTask}
                onClick={() => guarded(newTask)}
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
                onClick={newLink}
              >
                新增链接
              </Button>
            )}
            {page === "files" && (
              <Button
                icon="plus"
                variant="primary"
                size="page"
                disabled={busy || !desktop || !!data.configError}
                onClick={() => void work(() => importFile())}
              >
                导入文件
              </Button>
            )}
          </header>
          <div className="page-body" key={page}>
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
                              loadTask(null);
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
            {data.appError && (
              <div className="banner info">{data.appError}</div>
            )}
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
                        <Button onClick={() => setPage("settings")}>
                          查看详情
                        </Button>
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
            {page === "tasks" && (
              <>
                <div className="metrics">
                  <MetricCard
                    icon="tasks"
                    label="全部任务"
                    value={data.config.tasks.length}
                    detail="个任务"
                  />
                  <MetricCard
                    icon="play"
                    label="运行中"
                    value={
                      data.runs.filter((r) => r.status === "running").length
                    }
                    detail="个运行实例"
                  />
                  <MetricCard
                    icon="clock"
                    label="需要关注"
                    value={
                      data.config.tasks.filter((t) =>
                        ["failed", "abnormal"].includes(
                          data.runs.find((r) => r.taskId === t.id)?.status ??
                            "",
                        ),
                      ).length
                    }
                    detail="个任务"
                  />
                  <MetricCard
                    icon="files"
                    label="导入文件"
                    value={data.files.length}
                    detail="个可用文件"
                  />
                </div>
                <div className="workspace">
                  <Card className="task-list">
                    <div className="section-title">
                      <h2>
                        我的任务
                        <span className="task-list-hint">
                          {isFilteringTasks
                            ? "搜索中暂不支持排序 · 右键任务可管理"
                            : data.config.tasks.length > 1
                              ? "拖动图标排序 · 右键任务可管理"
                              : "右键任务可管理"}
                        </span>
                      </h2>
                      <div
                        className={`task-search${searchOpen ? " expanded" : ""}`}
                      >
                        {searchOpen && (
                          <input
                            id="task-search"
                            autoFocus
                            type="search"
                            aria-label="搜索任务"
                            placeholder="搜索任务名称或命令…"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Escape") {
                                e.preventDefault();
                                setSearchOpen(false);
                                setQuery("");
                                searchToggleRef.current?.focus();
                              }
                            }}
                          />
                        )}
                        <Button
                          ref={searchToggleRef}
                          type="button"
                          size="icon"
                          variant="muted-icon"
                          className="task-search-toggle"
                          aria-label={searchOpen ? "收起搜索" : "搜索任务"}
                          title={searchOpen ? "收起搜索" : "搜索任务"}
                          aria-expanded={searchOpen}
                          aria-controls={searchOpen ? "task-search" : undefined}
                          onClick={() => {
                            setSearchOpen(!searchOpen);
                            if (searchOpen) setQuery("");
                          }}
                        >
                          <Icon
                            name={searchOpen ? "close" : "search"}
                            size={16}
                          />
                        </Button>
                      </div>
                    </div>
                    <SortableList
                      items={data.config.tasks}
                      filter={
                        isFilteringTasks
                          ? (task) =>
                              `${task.name} ${JSON.stringify(task.command)}`
                                .toLowerCase()
                                .includes(query.toLowerCase())
                          : undefined
                      }
                      itemLabel="任务"
                      listLabel="任务列表"
                      reorderEnabled={canReorderTasks}
                      onDragStart={() => setTaskContextMenu(null)}
                      onReorder={(nextTasks) =>
                        work(
                          () => persist({ ...data.config, tasks: nextTasks }),
                          "reorder",
                        )
                      }
                      empty={
                        <div className="list-empty">
                          <Icon name="tasks" size={30} />
                          <strong>从第一个任务开始</strong>
                          <p>一条命令，一处管理。</p>
                          <Button
                            icon="plus"
                            disabled={!canCreateTask}
                            onClick={newTask}
                          >
                            新增任务
                          </Button>
                        </div>
                      }
                      noMatch={<p className="empty-small">没有匹配的任务</p>}
                      renderItem={(task, { reorderEnabled, anyDragging }) => {
                        const latestRun = data.runs.find(
                          (r) => r.taskId === task.id,
                        );
                        const activeRun = data.runs.find(
                          (r) => r.taskId === task.id && active(r.status),
                        );
                        return (
                          <SortableRow
                            key={task.id}
                            id={task.id}
                            name={task.name}
                            icon="terminal"
                            dragTitle="拖动调整任务顺序"
                            reorderEnabled={reorderEnabled}
                            contextOpen={taskContextMenu?.taskId === task.id}
                            contextMenuDisabled={
                              busy ||
                              !!taskDialog ||
                              !!confirm ||
                              !!pendingConfig ||
                              anyDragging
                            }
                            onOpenContextMenu={(position) =>
                              setTaskContextMenu({
                                taskId: task.id,
                                ...position,
                              })
                            }
                            subtitle={
                              <code>
                                {task.command.mode === "direct"
                                  ? task.command.text
                                  : task.command.parts
                                      .map((p) => {
                                        if (p.kind !== "file") return p.value;
                                        const found = findImportedFile(
                                          data.root,
                                          data.files,
                                          p.file_id,
                                        );
                                        return found
                                          ? found.name
                                          : p.file_id
                                            ? `${p.file_id}（缺失）`
                                            : "未选择文件";
                                      })
                                      .join(" ")}
                              </code>
                            }
                            contentAddon={
                              task.autoStart && (
                                <span
                                  title="任务自动启动"
                                  className="auto-mark"
                                >
                                  A
                                </span>
                              )
                            }
                            middle={
                              <div className="task-row-bottom">
                                <Badge status={latestRun?.status} />
                              </div>
                            }
                            actions={
                              activeRun ? (
                                <Button
                                  icon="stop"
                                  variant="stop"
                                  loading={busyAction === `row:${task.id}:stop`}
                                  disabled={
                                    busy ||
                                    !desktop ||
                                    activeRun.status === "stopping" ||
                                    activeRun.status === "abnormal"
                                  }
                                  title={
                                    activeRun.status === "abnormal"
                                      ? "存在异常运行实例，请先核查"
                                      : undefined
                                  }
                                  aria-label={`停止 ${task.name}`}
                                  onClick={() =>
                                    void work(
                                      () => runTaskFromList(task, "stop"),
                                      `row:${task.id}:stop`,
                                    )
                                  }
                                >
                                  {activeRun.status === "stopping"
                                    ? "停止中…"
                                    : "停止"}
                                </Button>
                              ) : (
                                <Button
                                  icon="play"
                                  loading={
                                    busyAction === `row:${task.id}:start`
                                  }
                                  disabled={
                                    busy ||
                                    !desktop ||
                                    !!data.configError ||
                                    !!data.runtimeError
                                  }
                                  title={
                                    !desktop
                                      ? "请在桌面应用中使用此功能"
                                      : undefined
                                  }
                                  aria-label={`运行 ${task.name}`}
                                  onClick={() =>
                                    void work(
                                      () => runTaskFromList(task, "start"),
                                      `row:${task.id}:start`,
                                    )
                                  }
                                >
                                  运行
                                </Button>
                              )
                            }
                          />
                        );
                      }}
                    />
                  </Card>
                </div>
              </>
            )}
            {page === "links" && (
              <Card className="task-list">
                <div className="section-title">
                  <h2>
                    快捷链接
                    <span className="task-list-hint">
                      {isFilteringLinks
                        ? "搜索中暂不支持排序 · 右键链接可管理"
                        : data.config.links.length > 1
                          ? "拖动图标排序 · 右键链接可管理"
                          : "右键链接可管理"}
                    </span>
                  </h2>
                  <div
                    className={`task-search${linkSearchOpen ? " expanded" : ""}`}
                  >
                    {linkSearchOpen && (
                      <input
                        id="link-search"
                        autoFocus
                        type="search"
                        aria-label="搜索快捷链接"
                        placeholder="搜索名称或网址…"
                        value={linkQuery}
                        onChange={(e) => setLinkQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            e.preventDefault();
                            setLinkSearchOpen(false);
                            setLinkQuery("");
                            linkSearchToggleRef.current?.focus();
                          }
                        }}
                      />
                    )}
                    <Button
                      ref={linkSearchToggleRef}
                      type="button"
                      size="icon"
                      variant="muted-icon"
                      className="task-search-toggle"
                      aria-label={linkSearchOpen ? "收起搜索" : "搜索快捷链接"}
                      title={linkSearchOpen ? "收起搜索" : "搜索快捷链接"}
                      aria-expanded={linkSearchOpen}
                      aria-controls={linkSearchOpen ? "link-search" : undefined}
                      onClick={() => {
                        setLinkSearchOpen(!linkSearchOpen);
                        if (linkSearchOpen) setLinkQuery("");
                      }}
                    >
                      <Icon
                        name={linkSearchOpen ? "close" : "search"}
                        size={16}
                      />
                    </Button>
                  </div>
                </div>
                <SortableList
                  items={data.config.links}
                  filter={
                    isFilteringLinks
                      ? (link) =>
                          `${link.name} ${link.url}`
                            .toLowerCase()
                            .includes(linkQuery.trim().toLowerCase())
                      : undefined
                  }
                  itemLabel="快捷链接"
                  listLabel="快捷链接列表"
                  reorderEnabled={canReorderLinks}
                  onDragStart={() => setLinkContextMenu(null)}
                  onReorder={(nextLinks) =>
                    work(
                      () => persist({ ...data.config, links: nextLinks }),
                      "reorder-links",
                    )
                  }
                  empty={
                    <div className="list-empty">
                      <Icon name="links" size={30} />
                      <strong>添加第一个快捷链接</strong>
                      <p>
                        本地服务后台或常用站点，一键以独立窗口打开，也可放到托盘菜单直达。
                      </p>
                      <Button
                        icon="plus"
                        disabled={!canCreateLink}
                        onClick={newLink}
                      >
                        新增链接
                      </Button>
                    </div>
                  }
                  noMatch={<p className="empty-small">没有匹配的快捷链接</p>}
                  renderItem={(link, { reorderEnabled, anyDragging }) => (
                    <SortableRow
                      key={link.id}
                      id={link.id}
                      name={link.name}
                      icon="links"
                      dragTitle="拖动调整链接顺序"
                      className="link-row"
                      reorderEnabled={reorderEnabled}
                      contextOpen={linkContextMenu?.linkId === link.id}
                      contextMenuDisabled={
                        busy ||
                        !!taskDialog ||
                        linkDialogOpen ||
                        !!confirm ||
                        !!pendingConfig ||
                        anyDragging
                      }
                      onOpenContextMenu={(position) =>
                        setLinkContextMenu({ linkId: link.id, ...position })
                      }
                      titleAddon={
                        link.showInTray && (
                          <span
                            title="在系统托盘菜单中显示"
                            className="link-tray-tag"
                          >
                            托盘
                          </span>
                        )
                      }
                      subtitle={
                        <code className="link-row-url" title={link.url}>
                          {link.url}
                        </code>
                      }
                      actions={
                        <Button
                          icon="arrow"
                          loading={busyAction === `link:${link.id}:open`}
                          disabled={busy || !desktop || !!data.configError}
                          title={
                            !desktop
                              ? "请在桌面应用中使用此功能"
                              : "在独立窗口中打开"
                          }
                          aria-label={`打开 ${link.name}`}
                          onClick={() =>
                            void work(
                              () => call("open_link", { linkId: link.id }),
                              `link:${link.id}:open`,
                            )
                          }
                        >
                          打开
                        </Button>
                      }
                    />
                  )}
                />
              </Card>
            )}
            {page === "files" && (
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
                      onClick={() => openDirectory("files")}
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
                              disabled={
                                busy || !!data.configError || refs.length > 0
                              }
                              onClick={() =>
                                setConfirm({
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
                      Python、JavaScript
                      或其他普通文件，可通过界面导入，或直接复制/移动到 files
                      文件夹中。
                    </p>
                    <div className="button-row">
                      <Button
                        icon="plus"
                        variant="primary"
                        disabled={busy || !desktop || !!data.configError}
                        onClick={() => void work(() => importFile())}
                      >
                        选择文件导入
                      </Button>
                      <Button
                        icon="files"
                        disabled={!desktop}
                        onClick={() => openDirectory("files")}
                      >
                        打开文件夹
                      </Button>
                    </div>
                  </div>
                )}
              </Card>
            )}
            {isSettingsPage && (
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
                    <input
                      type="checkbox"
                      className="switch"
                      checked={data.config.settings.launchAtLogin}
                      disabled={!desktop || !!data.configError}
                      onChange={(event) => {
                        const launchAtLogin = event.currentTarget.checked;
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
                      <p>
                        运行中的任务继续执行。明确退出会先停止所有受管进程。
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      role="switch"
                      className="switch"
                      checked
                      disabled
                    />
                  </label>
                  <label className="setting-row">
                    <div>
                      <strong>轻量模式</strong>
                      <p>
                        关闭窗口 1
                        分钟后自动回收界面资源，再次打开时重新加载；后台运行中的任务不受影响。
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      role="switch"
                      className="switch"
                      checked={data.config.settings.lightweightMode}
                      disabled={!desktop || !!data.configError}
                      onChange={(event) => {
                        const lightweightMode = event.currentTarget.checked;
                        void work(async () => {
                          await persist({
                            ...data.config,
                            settings: {
                              ...data.config.settings,
                              lightweightMode,
                            },
                          });
                          message.success(
                            lightweightMode
                              ? "已开启轻量模式。"
                              : "已关闭轻量模式。",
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
                      setConfirm({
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
                      onClick={() => openDirectory("root")}
                    >
                      打开配置目录
                    </Button>
                    <Button
                      icon="refresh"
                      disabled={!desktop || totalActive > 0}
                      onClick={() => guarded(reload)}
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
                      <strong>
                        {appVersion ? `v${appVersion}` : "读取中…"}
                      </strong>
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
                        <pre className="update-notes">
                          {updateInfo.notes.trim()}
                        </pre>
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
                      onClick={() => void checkForUpdates(false)}
                    >
                      {updateStatus === "checking" ? "正在检查…" : "检查更新"}
                    </Button>
                    {updateInfo && (
                      <Button
                        variant="primary"
                        loading={updateStatus === "installing"}
                        disabled={!desktop || updateStatus === "checking"}
                        onClick={requestInstallUpdate}
                      >
                        {updateStatus === "installing"
                          ? "正在更新…"
                          : "下载并安装"}
                      </Button>
                    )}
                  </div>
                  <p className="helper">
                    软件启动时会自动检查一次更新；安装前会先停止运行中的任务并重启软件。
                    {checkedAt ? ` 上次检查：${dateTime(checkedAt)}` : ""}
                  </p>
                </Card>
              </div>
            )}
          </div>
        </main>
      </div>
      <Modal
        open={!!taskDialog}
        titleId="task-dialog-title"
        onClose={closeTaskDialog}
        onExited={() => {
          if (!taskDialog) loadTask(null);
        }}
        backdropClose
        active={!confirm && !pendingConfig}
        backdropClassName="task-dialog-backdrop"
        className={`task-modal ${taskDialog === "logs" ? "logs-modal" : "editor-modal"}`}
      >
        <Button
          size="icon"
          className="modal-close"
          icon="close"
          aria-label="关闭弹窗"
          disabled={busy}
          onClick={closeTaskDialog}
        />
        {taskDialog === "edit" && draft && (
          <section className="editor">
            <div className="section-title task-modal-header">
              <div>
                <div className="eyebrow">TASK CONFIGURATION</div>
                <h2 id="task-dialog-title">
                  {data.config.tasks.some((task) => task.id === draft.id)
                    ? "编辑任务"
                    : "新增任务"}{" "}
                  · {draft.name || "新任务"}{" "}
                  {dirty && <span className="unsaved">未保存</span>}
                </h2>
              </div>
            </div>
            <div className="editor-body">
              <div className="form-grid">
                <label className="field">
                  <span>
                    任务名称 <b>*</b>
                  </span>
                  <input
                    value={draft.name}
                    placeholder="例如：本地开发服务"
                    onChange={(e) =>
                      setDraft({ ...draft, name: e.target.value })
                    }
                  />
                </label>
                <label className="check-field">
                  <input
                    type="checkbox"
                    checked={draft.autoStart}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        autoStart: e.target.checked,
                      })
                    }
                  />
                  软件启动时自动运行此任务
                </label>
              </div>
              <div className="field">
                <span>命令编辑方式</span>
                <div className="segmented">
                  {(["direct", "composed"] as const).map((mode) => (
                    <button
                      key={mode}
                      className={draft.command.mode === mode ? "selected" : ""}
                      onClick={() => {
                        if (mode !== draft.command.mode)
                          setConfirm({
                            title: "切换命令编辑方式？",
                            body: "两种方式不自动转换，切换会清空当前命令内容。",
                            label: "切换方式",
                            action: () =>
                              setDraft({
                                ...draft,
                                command:
                                  mode === "direct"
                                    ? { mode, text: "" }
                                    : {
                                        mode,
                                        parts: [
                                          {
                                            kind: "program",
                                            value: "",
                                          },
                                        ],
                                      },
                              }),
                          });
                      }}
                    >
                      {mode === "direct" ? "完整命令" : "组合编辑"}
                    </button>
                  ))}
                </div>
              </div>
              {draft.command.mode === "direct" ? (
                <label className="field">
                  <span>完整终端命令</span>
                  <textarea
                    className="code-input"
                    rows={3}
                    value={draft.command.text}
                    placeholder={"例如：node server.js --port ${port}"}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        command: {
                          mode: "direct",
                          text: e.target.value,
                        },
                      })
                    }
                  />
                </label>
              ) : (
                <div className="parts">
                  <div className="field">
                    <span>
                      命令组成项 <small>按顺序用空格连接为一条命令</small>
                    </span>
                  </div>
                  {draft.command.parts.map((part, index) => (
                    <div className="part-row" key={index}>
                      <span className="part-number">
                        {String(index + 1).padStart(2, "0")}
                      </span>
                      {index === 0 ? (
                        <span className="part-label">程序</span>
                      ) : (
                        <select
                          aria-label={`第 ${index + 1} 项类型`}
                          value={part.kind}
                          onChange={(e) =>
                            updatePart(
                              index,
                              e.target.value === "file"
                                ? {
                                    kind: "file",
                                    file_id: data.files[0]?.id ?? "",
                                  }
                                : { kind: "text", value: "" },
                            )
                          }
                        >
                          <option value="text">文本</option>
                          <option value="file">文件引用</option>
                        </select>
                      )}
                      {part.kind === "file" ? (
                        (() => {
                          const matchedFile = findImportedFile(
                            data.root,
                            data.files,
                            part.file_id,
                          );
                          return (
                            <select
                              className="part-value"
                              aria-label={`第 ${index + 1} 项文件`}
                              value={matchedFile?.id ?? part.file_id}
                              onChange={(e) =>
                                updatePart(index, {
                                  kind: "file",
                                  file_id: e.target.value,
                                })
                              }
                            >
                              <option value="">选择导入文件</option>
                              {part.file_id && !matchedFile && (
                                <option value={part.file_id}>
                                  {part.file_id}（文件缺失）
                                </option>
                              )}
                              {data.files.map((f) => (
                                <option key={f.id} value={f.id}>
                                  {f.name}
                                </option>
                              ))}
                            </select>
                          );
                        })()
                      ) : (
                        <input
                          className="part-value code-input"
                          aria-label={
                            index === 0 ? "运行程序" : `第 ${index + 1} 项文本`
                          }
                          value={part.value}
                          placeholder={
                            index === 0
                              ? "python、node 或程序路径"
                              : "自由文本 / 参数 / ${变量}"
                          }
                          onChange={(e) =>
                            updatePart(index, {
                              ...part,
                              value: e.target.value,
                            })
                          }
                        />
                      )}{" "}
                      {index > 0 && (
                        <div className="part-actions">
                          <button
                            title="上移"
                            aria-label={`上移第 ${index + 1} 项`}
                            disabled={index === 1}
                            onClick={() => movePart(index, -1)}
                          >
                            ↑
                          </button>
                          <button
                            title="下移"
                            aria-label={`下移第 ${index + 1} 项`}
                            disabled={
                              draft.command.mode !== "composed" ||
                              index === draft.command.parts.length - 1
                            }
                            onClick={() => movePart(index, 1)}
                          >
                            ↓
                          </button>
                          <button
                            title="移除"
                            aria-label={`移除第 ${index + 1} 项`}
                            onClick={() => {
                              if (draft.command.mode === "composed")
                                setDraft({
                                  ...draft,
                                  command: {
                                    mode: "composed",
                                    parts: draft.command.parts.filter(
                                      (_, i) => i !== index,
                                    ),
                                  },
                                });
                            }}
                          >
                            ×
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                  <Button
                    icon="plus"
                    variant="text"
                    size="text"
                    onClick={() => {
                      if (draft.command.mode === "composed")
                        setDraft({
                          ...draft,
                          command: {
                            mode: "composed",
                            parts: [
                              ...draft.command.parts,
                              { kind: "text", value: "" },
                            ],
                          },
                        });
                    }}
                  >
                    添加组成项
                  </Button>
                  {missingFiles.length > 0 && (
                    <p className="inline-error">
                      引用的文件不存在：{missingFiles.join("、")}。请放入 files
                      目录或重新选择。
                    </p>
                  )}
                </div>
              )}
              <label className="field">
                <span>工作目录</span>
                <div className="input-action">
                  <input
                    className="code-input"
                    value={draft.workingDirectory}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        workingDirectory: e.target.value,
                      })
                    }
                  />
                  <Button
                    icon="files"
                    loading={busyAction === "chooseDir"}
                    disabled={busy}
                    onClick={() => void work(chooseDirectory, "chooseDir")}
                  >
                    选择
                  </Button>
                </div>
              </label>
              <details className="environment">
                <summary>
                  任务环境变量{" "}
                  <span className="muted">
                    {Object.keys(draft.environment).length} 项 ·
                    覆盖继承的系统环境
                  </span>
                </summary>
                <EnvironmentEditor
                  value={draft.environment}
                  onChange={(environment) =>
                    setDraft({ ...draft, environment })
                  }
                />
              </details>
              <div className="variables-block">
                <div className="section-title">
                  <h3>输入变量</h3>
                  <span className="muted">同名共享赋值 · 默认记住上次输入</span>
                </div>
                {names.length ? (
                  names.map((name) => {
                    const variable = draft.variables[name] ?? {
                      value: null,
                      allowEmpty: false,
                    };
                    return (
                      <div className="variable-row" key={name}>
                        <label>
                          <code>{"${" + name + "}"}</code>
                          <input
                            aria-label={`输入变量 ${name}`}
                            value={variable.value ?? ""}
                            placeholder={
                              variable.allowEmpty
                                ? "允许空值"
                                : "必填，尚未赋值"
                            }
                            onChange={(e) =>
                              setDraft({
                                ...draft,
                                variables: {
                                  ...draft.variables,
                                  [name]: {
                                    ...variable,
                                    value: e.target.value,
                                  },
                                },
                              })
                            }
                          />
                        </label>
                        <label className="check-inline">
                          <input
                            type="checkbox"
                            checked={variable.allowEmpty}
                            onChange={(e) =>
                              setDraft({
                                ...draft,
                                variables: {
                                  ...draft.variables,
                                  [name]: {
                                    ...variable,
                                    allowEmpty: e.target.checked,
                                  },
                                },
                              })
                            }
                          />
                          允许空值
                        </label>
                      </div>
                    );
                  })
                ) : (
                  <p className="helper">
                    在命令、工作目录或环境变量值中写入 <code>{"${名称}"}</code>
                    ，这里会自动生成输入框。
                  </p>
                )}
                <p className="helper">
                  变量按字面文本替换，请自行添加必要引号。
                  <code>{"$${名称}"}</code> 表示字面量占位符。
                </p>
              </div>
              <div className="command-preview">
                <div className="section-title">
                  <span>
                    <Icon name="terminal" size={15} /> 最终命令预览
                  </span>
                  <span className="muted">
                    {missing.length
                      ? `${missing.length} 个变量待填写`
                      : "运行前确认"}
                  </span>
                </div>
                <pre>
                  {previewError || preview?.command || "填写命令后在此预览"}
                </pre>
                <div className="preview-context">
                  <span
                    className="preview-working-directory"
                    title={preview?.workingDirectory}
                  >
                    工作目录：{preview?.workingDirectory ?? "计算中…"}
                  </span>
                  {preview && Object.keys(preview.environment).length > 0 && (
                    <span>
                      环境覆盖：
                      {Object.entries(preview.environment)
                        .map(([k, v]) => `${k}=${v}`)
                        .join(" · ")}
                    </span>
                  )}
                </div>
              </div>
            </div>
            <div className="editor-footer">
              <Button disabled={busy} onClick={closeTaskDialog}>
                取消
              </Button>
              {splitPrimaryAction && (
                <SplitButton
                  primaryAction={splitPrimaryAction}
                  items={splitMenuItems}
                  menuLabel="其他任务操作"
                  triggerAriaLabel="展开其他任务操作"
                  menuDisabled={busy}
                  active={taskDialog === "edit" && !confirm && !pendingConfig}
                />
              )}
            </div>
          </section>
        )}
        {taskDialog === "logs" && (
          <section className="output-panel">
            <div className="section-title task-modal-header">
              <h2 id="task-dialog-title">
                <Icon name="terminal" size={17} />
                {draft?.name} · 运行日志
              </h2>
              <div className="button-row">
                <Button
                  icon="copy"
                  disabled={!output.length}
                  onClick={() =>
                    void work(async () => {
                      await navigator.clipboard.writeText(
                        output.map((o) => o.text).join(""),
                      );
                      message.success("已复制本次运行输出。");
                    }, "copyOutput")
                  }
                >
                  复制
                </Button>
                <Button
                  loading={busyAction === "clearOutput"}
                  disabled={busy || !run}
                  onClick={() =>
                    void work(async () => {
                      await call("clear_output", { runId: run!.id });
                      setOutput([]);
                      await refresh();
                      message.success("已清空本次运行输出。");
                    }, "clearOutput")
                  }
                >
                  清空本次
                </Button>
              </div>
            </div>
            <div className="output-body">
              <div className="output-toolbar">
                <select
                  aria-label="运行历史"
                  value={run?.id ?? ""}
                  onChange={(e) => setChosenRun(e.target.value)}
                >
                  <option value="" disabled>
                    选择运行记录
                  </option>
                  {taskRuns.map((r) => (
                    <option value={r.id} key={r.id}>
                      {dateTime(r.startedAt)} · {statusText[r.status]}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="输出筛选"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                >
                  <option value="all">全部输出</option>
                  <option value="stdout">标准输出</option>
                  <option value="stderr">错误输出</option>
                </select>
                <label className="check-inline">
                  <input
                    type="checkbox"
                    checked={follow}
                    onChange={(e) => setFollow(e.target.checked)}
                  />
                  跟随输出
                </label>
              </div>
              {run && (
                <div className="run-info">
                  <Badge status={run.status} />
                  <span>开始于 {dateTime(run.startedAt)}</span>
                  <span>
                    <Icon name="clock" size={13} />
                    {duration(run, clock)}
                  </span>
                  {run.endedAt && <span>结束于 {dateTime(run.endedAt)}</span>}
                  {run.exitCode !== null && <span>退出码 {run.exitCode}</span>}
                </div>
              )}
              {run?.message && (
                <div
                  className={`banner ${["failed", "abnormal"].includes(run.status) ? "danger" : "info"}`}
                >
                  {run.message}
                </div>
              )}
              {run?.status === "abnormal" && (
                <div className="button-row recovery-actions">
                  <Button
                    disabled={busy}
                    onClick={() =>
                      void work(async () => {
                        await call("cleanup_run", {
                          runId: run.id,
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
                        body: "将结束该运行实例仍存活的受管进程，并核查结束状态。",
                        label: "清理并核查",
                        action: () =>
                          void work(async () => {
                            await call("cleanup_run", {
                              runId: run.id,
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
              )}
              {run?.truncated && (
                <p className="truncate-note">
                  输出已超过 10 MB，较早内容已丢弃。
                </p>
              )}
              <div
                className="terminal-output"
                ref={outputRef}
                role="log"
                aria-label="运行输出内容"
              >
                {output.length ? (
                  output
                    .filter((o) => filter === "all" || filter === o.stream)
                    .map((o, i) => (
                      <span
                        key={i}
                        className={o.stream}
                        title={`${o.stream} · ${dateTime(o.at)}`}
                      >
                        {o.text}
                      </span>
                    ))
                ) : (
                  <div className="terminal-empty">
                    <Icon name="terminal" size={24} />
                    <span>
                      {run
                        ? "本次运行暂无输出"
                        : "任务启动后，标准输出与错误输出会显示在这里"}
                    </span>
                  </div>
                )}
              </div>
              <div className="output-footer">
                <span>最近 20 次运行 · 每次最多 10 MB</span>
                <button
                  className="link-button"
                  disabled={busy || !taskRuns.length || !!running}
                  onClick={() =>
                    setConfirm({
                      title: "清除全部运行历史？",
                      body: "将永久删除此任务的全部运行记录与输出日志。",
                      label: "清除全部历史",
                      action: () =>
                        void work(async () => {
                          await call("clear_history", {
                            taskId: selected,
                          });
                          await refresh();
                          setOutput([]);
                          message.success("已清除全部运行历史。");
                        }),
                    })
                  }
                >
                  清除全部历史
                </button>
              </div>
              {run && (
                <details className="snapshot-details">
                  <summary>查看启动时的配置快照</summary>
                  <pre>
                    {JSON.stringify(
                      { task: run.snapshot, executed: run.preview },
                      null,
                      2,
                    )}
                  </pre>
                </details>
              )}
            </div>
          </section>
        )}
      </Modal>
      <Modal
        open={!!confirm}
        titleId="confirm-title"
        onClose={closeConfirm}
        backdropClose
        active={!pendingConfig}
      >
        {confirm && (
          <>
            <h2 id="confirm-title">{confirm.title}</h2>
            <p>{confirm.body}</p>
            <div className="button-row">
              <Button autoFocus onClick={closeConfirm}>
                取消
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  const action = confirm.action;
                  setConfirm(null);
                  action();
                }}
              >
                {confirm.label ?? "继续"}
              </Button>
            </div>
          </>
        )}
      </Modal>
      <Modal
        open={linkDialogOpen}
        titleId="link-dialog-title"
        className="link-modal"
        active={!confirm && !pendingConfig}
        onClose={closeLinkDialog}
        onExited={() => {
          setLinkDraft(null);
          setLinkBaseline("");
          setLinkSubmitAttempted(false);
        }}
      >
        {linkDraft && (
          <>
            <div className="link-modal-header">
              <div>
                <div className="eyebrow">QUICK LINK</div>
                <h2 id="link-dialog-title">
                  {data.config.links.some((item) => item.id === linkDraft.id)
                    ? "编辑快捷链接"
                    : "新增快捷链接"}
                </h2>
              </div>
              <Button
                icon="close"
                size="icon"
                variant="muted-icon"
                aria-label="关闭弹窗"
                disabled={busy}
                onClick={closeLinkDialog}
              />
            </div>
            <form
              className="link-modal-form"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                if (!linkDraft) return;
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
                  setLinkSubmitAttempted(true);
                  return;
                }
                if (linkSaveNoop) return;
                void work(() => saveLink(normalized), "save-link");
              }}
            >
              <label className="field">
                <span>
                  名称 <b>*</b>
                </span>
                <input
                  autoFocus
                  value={linkDraft.name}
                  placeholder="例如：本地后台"
                  aria-invalid={showLinkNameError || undefined}
                  aria-describedby={
                    showLinkNameError ? "link-name-error" : undefined
                  }
                  onChange={(e) =>
                    setLinkDraft({ ...linkDraft, name: e.target.value })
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
                <input
                  type="text"
                  inputMode="url"
                  value={linkDraft.url}
                  placeholder="http://localhost:3000 或 https://example.com"
                  aria-invalid={showLinkUrlError || undefined}
                  aria-describedby={
                    showLinkUrlError ? "link-url-error" : undefined
                  }
                  onChange={(e) =>
                    setLinkDraft({ ...linkDraft, url: e.target.value })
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
                <input
                  type="checkbox"
                  checked={linkDraft.showInTray}
                  onChange={(e) =>
                    setLinkDraft({
                      ...linkDraft,
                      showInTray: e.target.checked,
                    })
                  }
                />
                在系统托盘菜单中显示
              </label>
              <div className="link-modal-footer">
                <Button disabled={busy} onClick={closeLinkDialog}>
                  取消
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  loading={busyAction === "save-link"}
                  disabled={
                    busy ||
                    !desktop ||
                    !!data.configError ||
                    (!!existingLink && (!linkDirty || linkSaveNoop))
                  }
                >
                  保存
                </Button>
              </div>
            </form>
          </>
        )}
      </Modal>
      <Modal
        open={!!pendingConfig}
        titleId="conflict-title"
        onClose={closePendingConfig}
      >
        {pendingConfig && (
          <>
            <div className="eyebrow">CONFIGURATION CONFLICT</div>
            <h2 id="conflict-title">配置已在外部修改</h2>
            <p>
              保存已停止。你可以加载磁盘上的版本，或用本次准备保存的配置覆盖。覆盖前会备份磁盘版本。
            </p>
            <p className="helper">加载磁盘版本需要先停止全部任务。</p>
            <div className="button-row">
              <Button disabled={busy} onClick={() => setPendingConfig(null)}>
                取消
              </Button>
              <Button
                loading={busyAction === "reload"}
                disabled={busy || totalActive > 0}
                onClick={reload}
              >
                加载磁盘版本
              </Button>
              <Button
                variant="primary"
                loading={busyAction === "overwrite"}
                disabled={busy}
                onClick={() =>
                  void work(async () => {
                    const config = pendingConfig;
                    await persist(config, true);
                    const task = config.tasks.find((t) => t.id === selected);
                    if (task) loadTask(task);
                    else if (taskDialog) setTaskDialog(null);
                    if (linkDialogOpen && linkDraft) {
                      const savedLink = config.links.find(
                        (item) => item.id === linkDraft.id,
                      );
                      if (savedLink) {
                        setLinkDraft(clone(savedLink));
                        setLinkBaseline(JSON.stringify(savedLink));
                      }
                      setLinkDialogOpen(false);
                      setLinkSubmitAttempted(false);
                    }
                    setPendingConfig(null);
                    message.success("已备份磁盘版本并保存配置。");
                  }, "overwrite")
                }
              >
                备份并覆盖
              </Button>
            </div>
          </>
        )}
      </Modal>
      <ContextMenu
        position={
          contextTask && taskContextMenu
            ? { x: taskContextMenu.x, y: taskContextMenu.y }
            : null
        }
        items={taskContextMenuItems}
        label={contextTask ? `${contextTask.name} 操作菜单` : "任务操作菜单"}
        onClose={() => setTaskContextMenu(null)}
      />
      <ContextMenu
        position={
          contextLink && linkContextMenu
            ? { x: linkContextMenu.x, y: linkContextMenu.y }
            : null
        }
        items={linkContextMenuItems}
        label={
          contextLink ? `${contextLink.name} 操作菜单` : "快捷链接操作菜单"
        }
        onClose={() => setLinkContextMenu(null)}
      />
      <MessageHost />
    </div>
  );
}

function UpdateProgressBar({ progress }: { progress: UpdateProgress | null }) {
  const percent = updateProgressPercent(progress);
  return (
    <div className="update-progress" aria-live="polite">
      <div className="update-progress-meta">
        <span>{updateStageText(progress)}</span>
        {percent !== null && <b>{percent}%</b>}
      </div>
      <div
        className="update-progress-track"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
      >
        <div
          className={`update-progress-fill${percent === null ? " indeterminate" : ""}`}
          style={percent === null ? undefined : { width: `${percent}%` }}
        />
      </div>
    </div>
  );
}

function EnvironmentEditor({
  value,
  onChange,
}: {
  value: Record<string, string>;
  onChange: (value: Record<string, string>) => void;
}) {
  const [rows, setRows] = useState<[string, string][]>(() =>
    Object.entries(value),
  );
  const signature = JSON.stringify(value);
  const previous = useRef(signature);
  useEffect(() => {
    if (signature !== previous.current) {
      setRows(Object.entries(value));
      previous.current = signature;
    }
  }, [signature, value]);
  function update(next: [string, string][]) {
    setRows(next);
    const result = Object.fromEntries(next.filter(([key]) => key));
    previous.current = JSON.stringify(result);
    onChange(result);
  }
  return (
    <div className="environment-editor">
      {rows.map(([key, val], index) => (
        <div className="env-row" key={index}>
          <input
            aria-label={`环境变量 ${index + 1} 名称`}
            placeholder="名称，例如 PATH"
            value={key}
            onChange={(e) =>
              update(
                rows.map((row, i) =>
                  i === index ? [e.target.value, val] : row,
                ),
              )
            }
          />
          <input
            aria-label={`环境变量 ${index + 1} 值`}
            placeholder="值，支持 ${变量}"
            value={val}
            onChange={(e) =>
              update(
                rows.map((row, i) =>
                  i === index ? [key, e.target.value] : row,
                ),
              )
            }
          />
          <Button
            icon="trash"
            aria-label={`移除环境变量 ${index + 1}`}
            onClick={() => update(rows.filter((_, i) => i !== index))}
          />
        </div>
      ))}
      {rows.some(
        ([k], i) => k && rows.findIndex(([other]) => other === k) !== i,
      ) && <p className="inline-error">名称重复，仅最后一项会保存，请修改。</p>}
      <Button
        icon="plus"
        variant="text"
        size="text"
        onClick={() => update([...rows, ["", ""]])}
      >
        添加环境变量
      </Button>
    </div>
  );
}
export default App;
