import { useState } from "react";
import { desktop } from "../api";
import {
  Badge,
  Button,
  Card,
  ExpandableSearch,
  Icon,
  MetricCard,
  SortableList,
  SortableRow,
  type ActionMenuItem,
} from "../components/ui";
import { active, findImportedFile, type Snapshot, type Task } from "../domain";
import { missingVariables } from "../lib/appUtils";

export function TasksPage({
  data,
  busy,
  busyAction,
  canCreateTask,
  modalOpen,
  onNewTask,
  onOpenTaskDialog,
  onReorderTasks,
  onRunTask,
  onDuplicateTask,
  onDeleteTask,
  work,
}: {
  data: Snapshot;
  busy: boolean;
  busyAction: string | null;
  canCreateTask: boolean;
  modalOpen: boolean;
  onNewTask: () => void;
  onOpenTaskDialog: (task: Task, dialog: "edit" | "logs") => void;
  onReorderTasks: (nextTasks: Task[]) => Promise<void>;
  onRunTask: (
    task: Task,
    action: "start" | "stop" | "restart",
  ) => Promise<void>;
  onDuplicateTask: (task: Task) => Promise<void>;
  onDeleteTask: (task: Task) => void;
  work: (action: () => Promise<void>, actionKey?: string) => Promise<void>;
}) {
  const [query, setQuery] = useState("");

  const isFilteringTasks = query.length > 0;
  const canReorderTasks =
    desktop &&
    !busy &&
    !data.configError &&
    !modalOpen &&
    !isFilteringTasks &&
    data.config.tasks.length > 1;

  function buildTaskMenuItems(task: Task): ActionMenuItem[] {
    const activeRun = data.runs.find(
      (r) => r.taskId === task.id && active(r.status),
    );
    const missing = missingVariables(task);
    return [
      ...(activeRun
        ? [
            {
              id: "stop",
              label: activeRun.status === "stopping" ? "正在停止…" : "停止任务",
              icon: "stop" as const,
              variant: "stop" as const,
              disabled:
                busy ||
                !desktop ||
                activeRun.status === "stopping" ||
                activeRun.status === "abnormal",
              onSelect: () =>
                void work(() => onRunTask(task, "stop"), `row:${task.id}:stop`),
            },
            {
              id: "restart",
              label: "重启任务",
              icon: "refresh" as const,
              disabled:
                busy ||
                !desktop ||
                missing.length > 0 ||
                activeRun.status === "abnormal" ||
                !!data.configError ||
                !!data.runtimeError,
              onSelect: () =>
                void work(
                  () => onRunTask(task, "restart"),
                  `row:${task.id}:restart`,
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
                  () => onRunTask(task, "start"),
                  `row:${task.id}:start`,
                ),
            },
          ]),
      {
        id: "edit",
        label: "编辑",
        icon: "edit",
        dividerBefore: true,
        disabled: busy,
        onSelect: () => onOpenTaskDialog(task, "edit"),
      },
      {
        id: "logs",
        label: "查看日志",
        icon: "terminal",
        disabled: busy,
        onSelect: () => onOpenTaskDialog(task, "logs"),
      },
      {
        id: "duplicate",
        label: "复制",
        icon: "copy",
        disabled: busy || !desktop || !!data.configError,
        onSelect: () =>
          void work(() => onDuplicateTask(task), `row:${task.id}:duplicate`),
      },
      {
        id: "delete",
        label: "删除",
        icon: "trash",
        variant: "stop",
        dividerBefore: true,
        disabled: busy || !desktop || !!activeRun || !!data.configError,
        onSelect: () => onDeleteTask(task),
      },
    ];
  }

  return (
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
          value={data.runs.filter((r) => r.status === "running").length}
          detail="个运行实例"
        />
        <MetricCard
          icon="clock"
          label="需要关注"
          value={
            data.config.tasks.filter((t) =>
              ["failed", "abnormal"].includes(
                data.runs.find((r) => r.taskId === t.id)?.status ?? "",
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
            <ExpandableSearch
              id="task-search"
              value={query}
              onChange={setQuery}
              ariaLabel="搜索任务"
              placeholder="搜索任务名称或命令…"
            />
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
            onReorder={(nextTasks) =>
              work(() => onReorderTasks(nextTasks), "reorder")
            }
            empty={
              <div className="list-empty">
                <Icon name="tasks" size={30} />
                <strong>从第一个任务开始</strong>
                <p>一条命令，一处管理。</p>
                <Button
                  icon="plus"
                  disabled={!canCreateTask}
                  onClick={onNewTask}
                >
                  新增任务
                </Button>
              </div>
            }
            noMatch={<p className="empty-small">没有匹配的任务</p>}
            renderItem={(task, { reorderEnabled, anyDragging }) => {
              const latestRun = data.runs.find((r) => r.taskId === task.id);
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
                  contextMenuDisabled={busy || modalOpen || anyDragging}
                  contextMenuItems={buildTaskMenuItems(task)}
                  contextMenuLabel={`${task.name} 操作菜单`}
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
                      <span title="任务自动启动" className="auto-mark">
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
                            () => onRunTask(task, "stop"),
                            `row:${task.id}:stop`,
                          )
                        }
                      >
                        {activeRun.status === "stopping" ? "停止中…" : "停止"}
                      </Button>
                    ) : (
                      <Button
                        icon="play"
                        loading={busyAction === `row:${task.id}:start`}
                        disabled={
                          busy ||
                          !desktop ||
                          !!data.configError ||
                          !!data.runtimeError
                        }
                        title={
                          !desktop ? "请在桌面应用中使用此功能" : undefined
                        }
                        aria-label={`运行 ${task.name}`}
                        onClick={() =>
                          void work(
                            () => onRunTask(task, "start"),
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
  );
}
