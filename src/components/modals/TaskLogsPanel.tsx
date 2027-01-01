import { useEffect, useRef, useState } from "react";
import { call, desktop } from "../../api";
import {
  Badge,
  Button,
  Checkbox,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  DialogTitle,
  Icon,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  message,
} from "../ui";
import {
  dateTime,
  duration,
  parseOutput,
  statusText,
  type Output,
  type Run,
  type Snapshot,
  type Task,
} from "../../domain";
import { formatError, type Confirmation } from "../../lib/appUtils";

export function TaskLogsPanel({
  taskId,
  draft,
  taskRuns,
  running,
  busy,
  busyAction,
  refresh,
  onConfirm,
  work,
}: {
  taskId: string | null;
  draft: Task | null;
  taskRuns: Run[];
  running: Run | undefined;
  busy: boolean;
  busyAction: string | null;
  refresh: () => Promise<Snapshot>;
  onConfirm: (confirmation: Confirmation | null) => void;
  work: (action: () => Promise<void>, actionKey?: string) => Promise<void>;
}) {
  const [chosenRun, setChosenRun] = useState("");
  const [output, setOutput] = useState<Output[]>([]);
  const [filter, setFilter] = useState("all");
  const [follow, setFollow] = useState(true);
  const [clock, setClock] = useState(Date.now());
  const lastOutputErrorRef = useRef("");
  const outputRef = useRef<HTMLDivElement>(null);

  const latest = taskRuns[0];
  const run = taskRuns.find((r) => r.id === chosenRun) ?? latest;

  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    lastOutputErrorRef.current = "";
    setOutput([]);
    if (!run || !desktop) return;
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
  }, [run?.id]);

  useEffect(() => {
    if (follow && outputRef.current)
      outputRef.current.scrollTop = outputRef.current.scrollHeight;
  }, [output, follow]);

  return (
    <section className="output-panel">
      <div className="section-title task-modal-header">
        <DialogTitle id="task-dialog-title">
          <Icon name="terminal" size={17} />
          {draft?.name} · 运行日志
        </DialogTitle>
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
          <Select
            value={run?.id ?? ""}
            disabled={taskRuns.length === 0}
            onValueChange={setChosenRun}
          >
            <SelectTrigger
              aria-label="运行历史"
              className="max-w-[270px] flex-1 max-[760px]:max-w-full"
            >
              <SelectValue placeholder="选择运行记录" />
            </SelectTrigger>
            <SelectContent>
              {taskRuns.map((r) => (
                <SelectItem value={r.id} key={r.id}>
                  {dateTime(r.startedAt)} · {statusText[r.status]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={filter} onValueChange={setFilter}>
            <SelectTrigger aria-label="输出筛选" className="w-[105px] shrink-0">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部输出</SelectItem>
              <SelectItem value="stdout">标准输出</SelectItem>
              <SelectItem value="stderr">错误输出</SelectItem>
            </SelectContent>
          </Select>
          <label className="check-inline">
            <Checkbox
              checked={follow}
              onCheckedChange={(checked) => setFollow(checked === true)}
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
                onConfirm({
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
          <p className="truncate-note">输出已超过 10 MB，较早内容已丢弃。</p>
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
            type="button"
            className="link-button"
            disabled={busy || !taskRuns.length || !!running}
            onClick={() =>
              onConfirm({
                title: "清除全部运行历史？",
                body: "将永久删除此任务的全部运行记录与输出日志。",
                label: "清除全部历史",
                action: () =>
                  void work(async () => {
                    await call("clear_history", {
                      taskId,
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
          <Collapsible className="snapshot-details">
            <CollapsibleTrigger className="collapsible-summary">
              <span>查看启动时的配置快照</span>
              <Icon
                name="chevron-down"
                size={14}
                className="collapsible-chevron text-muted"
              />
            </CollapsibleTrigger>
            <CollapsibleContent>
              <pre>
                {JSON.stringify(
                  { task: run.snapshot, executed: run.preview },
                  null,
                  2,
                )}
              </pre>
            </CollapsibleContent>
          </Collapsible>
        )}
      </div>
    </section>
  );
}
