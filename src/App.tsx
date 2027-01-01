import { useCallback, useEffect, useState } from "react";
import { call, desktop } from "./api";
import {
  active,
  classifyTaskWorkspaceDeletion,
  defaultWorkspacePath,
  normalizeTask,
  sameWorkspacePath,
  type Config,
  type Link,
  type Preview,
  type Task,
} from "./domain";
import { MessageHost, message } from "./components/ui";
import { TitleBar } from "./components/TitleBar";
import { AppBanners } from "./components/layout/AppBanners";
import { PageHeader } from "./components/layout/PageHeader";
import { Sidebar } from "./components/layout/Sidebar";
import { ConfigConflictModal } from "./components/modals/ConfigConflictModal";
import { ConfirmModal } from "./components/modals/ConfirmModal";
import { LinkModal } from "./components/modals/LinkModal";
import { TaskModal } from "./components/modals/TaskModal";
import { useSnapshot } from "./hooks/useSnapshot";
import { useUpdater } from "./hooks/useUpdater";
import {
  clone,
  formatError,
  missingVariables,
  type Confirmation,
  type Page,
} from "./lib/appUtils";
import { FilesPage } from "./pages/FilesPage";
import { LinksPage } from "./pages/LinksPage";
import { SettingsPage } from "./pages/SettingsPage";
import { TasksPage } from "./pages/TasksPage";

function App() {
  const { data, refresh } = useSnapshot();
  const [page, setPage] = useState<Page>("tasks");
  const isSettingsPage = page === "settings";
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<Task | null>(null);
  const [baseline, setBaseline] = useState("");
  const [taskDialog, setTaskDialog] = useState<"edit" | "logs" | null>(null);
  const [working, setWorking] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const busy = working && !isSettingsPage;
  const [pendingConfig, setPendingConfig] = useState<Config | null>(null);
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const [linkDraft, setLinkDraft] = useState<Link | null>(null);
  const [linkBaseline, setLinkBaseline] = useState("");
  const [linkDialogOpen, setLinkDialogOpen] = useState(false);
  const [linkSubmitAttempted, setLinkSubmitAttempted] = useState(false);
  const [previewResult, setPreview] = useState<Preview | null>(null);
  const [previewFor, setPreviewFor] = useState("");
  const [previewError, setPreviewError] = useState("");

  const totalActive = data.runs.filter((r) => active(r.status)).length;
  const updater = useUpdater({ totalActive, setConfirm });

  const preview = previewFor === JSON.stringify(draft) ? previewResult : null;
  const dirty = !!draft && JSON.stringify(draft) !== baseline;
  const linkDirty = !!linkDraft && JSON.stringify(linkDraft) !== linkBaseline;
  const taskRuns = data.runs.filter((r) => r.taskId === selected);
  const running = taskRuns.find((r) => active(r.status));
  const modalOpen =
    !!taskDialog || linkDialogOpen || !!confirm || !!pendingConfig;

  const loadTask = (task: Task | null) => {
    setSelected(task?.id ?? null);
    setDraft(task ? clone(task) : null);
    setBaseline(task ? JSON.stringify(task) : "");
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

  const closeConfirm = useCallback(() => setConfirm(null), []);
  const closePendingConfig = useCallback(() => setPendingConfig(null), []);

  function openTaskDialog(task: Task, dialog: "edit" | "logs") {
    loadTask(task);
    setTaskDialog(dialog);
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

  const openDirectory = (target: "root" | "files" = "root") =>
    void work(async () => {
      await call("open_directory", { target });
    });

  const reload = () =>
    void work(async () => {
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

  const canCreateTask = desktop && !!data.root && !data.configError && !busy;
  const canCreateLink = desktop && !data.configError && !busy;
  const canImportFile = !busy && desktop && !data.configError;

  const selectPage = (next: Page) =>
    guarded(() => {
      setPage(next);
      if (next !== "tasks") loadTask(null);
    });

  return (
    <div className="app-shell">
      <TitleBar />
      <div className="app-body">
        <Sidebar
          page={page}
          tasksCount={data.config.tasks.length}
          linksCount={data.config.links.length}
          totalActive={totalActive}
          hasUpdate={!!updater.updateInfo}
          inert={modalOpen}
          onSelectPage={selectPage}
        />
        <main className="main-content" inert={modalOpen}>
          <PageHeader
            page={page}
            canCreateTask={canCreateTask}
            canCreateLink={canCreateLink}
            canImportFile={canImportFile}
            onNewTask={() => guarded(newTask)}
            onNewLink={newLink}
            onImportFile={() => void work(importFile)}
          />
          <div className="page-body" key={page}>
            <AppBanners
              data={data}
              busy={busy}
              isSettingsPage={isSettingsPage}
              updateStatus={updater.updateStatus}
              updateInfo={updater.updateInfo}
              updateProgress={updater.updateProgress}
              updateDismissed={updater.updateDismissed}
              setUpdateDismissed={updater.setUpdateDismissed}
              setPage={setPage}
              requestInstallUpdate={updater.requestInstallUpdate}
              refresh={refresh}
              loadTaskNull={() => loadTask(null)}
              reload={reload}
              setConfirm={setConfirm}
              work={work}
            />
            {page === "tasks" && (
              <TasksPage
                data={data}
                busy={busy}
                busyAction={busyAction}
                canCreateTask={canCreateTask}
                modalOpen={modalOpen}
                onNewTask={newTask}
                onOpenTaskDialog={openTaskDialog}
                onReorderTasks={(nextTasks) =>
                  persist({ ...data.config, tasks: nextTasks })
                }
                onRunTask={runTaskFromList}
                onDuplicateTask={duplicateTask}
                onDeleteTask={requestDeleteTask}
                work={work}
              />
            )}
            {page === "links" && (
              <LinksPage
                data={data}
                busy={busy}
                busyAction={busyAction}
                canCreateLink={canCreateLink}
                modalOpen={modalOpen}
                onNewLink={newLink}
                onOpenLinkDialog={openLinkDialog}
                onDeleteLink={requestDeleteLink}
                onReorderLinks={(nextLinks) =>
                  persist({ ...data.config, links: nextLinks })
                }
                work={work}
              />
            )}
            {page === "files" && (
              <FilesPage
                data={data}
                busy={busy}
                busyAction={busyAction}
                refresh={refresh}
                onImportFile={importFile}
                onOpenDirectory={openDirectory}
                onConfirm={setConfirm}
                work={work}
              />
            )}
            {isSettingsPage && (
              <SettingsPage
                data={data}
                totalActive={totalActive}
                appVersion={updater.appVersion}
                updateStatus={updater.updateStatus}
                updateInfo={updater.updateInfo}
                updateError={updater.updateError}
                updateProgress={updater.updateProgress}
                checkedAt={updater.checkedAt}
                persist={persist}
                onOpenDirectory={openDirectory}
                onReload={() => guarded(reload)}
                onCheckForUpdates={updater.checkForUpdates}
                onRequestInstallUpdate={updater.requestInstallUpdate}
                onConfirm={setConfirm}
                work={work}
              />
            )}
          </div>
        </main>
      </div>
      <TaskModal
        taskDialog={taskDialog}
        selected={selected}
        data={data}
        draft={draft}
        dirty={dirty}
        taskRuns={taskRuns}
        running={running}
        preview={preview}
        previewError={previewError}
        busy={busy}
        busyAction={busyAction}
        active={!confirm && !pendingConfig}
        onChangeDraft={setDraft}
        onSaveAndClose={async () => {
          await saveTask();
          setTaskDialog(null);
        }}
        onTaskAction={taskAction}
        onChooseDirectory={chooseDirectory}
        onClose={closeTaskDialog}
        onExited={() => {
          if (!taskDialog) loadTask(null);
        }}
        onConfirm={setConfirm}
        refresh={refresh}
        work={work}
      />
      <ConfirmModal
        confirm={confirm}
        onClose={closeConfirm}
        onConfirm={(action) => {
          setConfirm(null);
          action();
        }}
      />
      <LinkModal
        open={linkDialogOpen}
        linkDraft={linkDraft}
        links={data.config.links}
        configError={data.configError}
        linkDirty={linkDirty}
        submitAttempted={linkSubmitAttempted}
        busy={busy}
        busyAction={busyAction}
        onChangeDraft={setLinkDraft}
        onSubmitAttempted={setLinkSubmitAttempted}
        onSave={(normalized) =>
          void work(() => saveLink(normalized), "save-link")
        }
        onClose={closeLinkDialog}
        onExited={() => {
          setLinkDraft(null);
          setLinkBaseline("");
          setLinkSubmitAttempted(false);
        }}
      />
      <ConfigConflictModal
        pendingConfig={pendingConfig}
        busy={busy}
        busyAction={busyAction}
        totalActive={totalActive}
        onClose={closePendingConfig}
        onReload={reload}
        onOverwrite={(config) =>
          void work(async () => {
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
      />
      <MessageHost />
    </div>
  );
}

export default App;
