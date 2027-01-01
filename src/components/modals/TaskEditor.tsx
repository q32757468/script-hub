import {
  Button,
  Checkbox,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  DialogTitle,
  Icon,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SplitButton,
  Textarea,
  type ActionMenuItem,
  type IconName,
  type SplitButtonAction,
} from "../ui";
import { EnvironmentEditor } from "../EnvironmentEditor";
import {
  findImportedFile,
  missingTaskFiles,
  variableNames,
  type Part,
  type Preview,
  type Run,
  type Snapshot,
  type Task,
} from "../../domain";
import {
  missingVariables,
  type Confirmation,
  type TaskActionKey,
} from "../../lib/appUtils";

const EMPTY_FILE_SENTINEL = "__empty_file__";

export function TaskEditor({
  data,
  draft,
  dirty,
  running,
  preview,
  previewError,
  busy,
  busyAction,
  active,
  onChangeDraft,
  onSaveAndClose,
  onTaskAction,
  onChooseDirectory,
  onClose,
  onConfirm,
  work,
}: {
  data: Snapshot;
  draft: Task;
  dirty: boolean;
  running: Run | undefined;
  preview: Preview | null;
  previewError: string;
  busy: boolean;
  busyAction: string | null;
  active: boolean;
  onChangeDraft: (next: Task) => void;
  onSaveAndClose: () => Promise<void>;
  onTaskAction: (action: "start" | "stop" | "restart") => Promise<void>;
  onChooseDirectory: () => Promise<void>;
  onClose: () => void;
  onConfirm: (confirmation: Confirmation | null) => void;
  work: (action: () => Promise<void>, actionKey?: string) => Promise<void>;
}) {
  const names = variableNames(draft);
  const missing = missingVariables(draft);
  const missingFiles = missingTaskFiles(data.root, draft, data.files);
  const isNewTask = !data.config.tasks.some((task) => task.id === draft.id);

  function updatePart(index: number, part: Part) {
    if (draft.command.mode !== "composed") return;
    const parts = [...draft.command.parts];
    parts[index] = part;
    onChangeDraft({ ...draft, command: { mode: "composed", parts } });
  }

  function movePart(index: number, direction: number) {
    if (draft.command.mode !== "composed") return;
    const parts = [...draft.command.parts];
    [parts[index], parts[index + direction]] = [
      parts[index + direction],
      parts[index],
    ];
    onChangeDraft({ ...draft, command: { mode: "composed", parts } });
  }

  const saveDisabled = busy || !dirty || !!data.configError;
  const startDisabled =
    busy ||
    !draft.name.trim() ||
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
      onSelect: () => void work(onSaveAndClose, "save"),
    },
    start: {
      label: dirty ? "保存并启动" : "启动任务",
      icon: "play",
      variant: "primary",
      disabled: startDisabled,
      onSelect: () => void work(() => onTaskAction("start"), "start"),
    },
    stop: {
      label: running?.status === "stopping" ? "正在停止…" : "停止任务",
      icon: "stop",
      variant: "stop",
      disabled: stopDisabled,
      onSelect: () => void work(() => onTaskAction("stop"), "stop"),
    },
    restart: {
      label: dirty ? "保存并重启" : "重启",
      icon: "refresh",
      variant: "primary",
      disabled: restartDisabled,
      onSelect: () => void work(() => onTaskAction("restart"), "restart"),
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
  const splitPrimaryAction: SplitButtonAction = {
    label: shownPrimarySpec.label,
    icon: shownPrimarySpec.icon,
    variant: shownPrimarySpec.variant,
    disabled: shownPrimarySpec.disabled,
    loading: activeTaskActionId !== null,
    onClick: shownPrimarySpec.onSelect,
  };
  const splitMenuItems: ActionMenuItem[] = menuActionIds.map((id) => {
    const spec = taskActions[id];
    return {
      id,
      label: spec.label,
      icon: spec.icon,
      variant: id === "stop" ? "stop" : id === "start" ? "primary" : "default",
      disabled: spec.disabled,
      onSelect: spec.onSelect,
    };
  });

  return (
    <section className="editor">
      <div className="section-title task-modal-header">
        <div>
          <div className="eyebrow">TASK CONFIGURATION</div>
          <DialogTitle id="task-dialog-title">
            {isNewTask ? "新增任务" : "编辑任务"} · {draft.name || "新任务"}{" "}
            {dirty && <span className="unsaved">未保存</span>}
          </DialogTitle>
        </div>
      </div>
      <div className="editor-body">
        <div className="form-grid">
          <label className="field">
            <span>
              任务名称 <b>*</b>
            </span>
            <Input
              value={draft.name}
              placeholder="例如：本地开发服务"
              onChange={(e) =>
                onChangeDraft({ ...draft, name: e.target.value })
              }
            />
          </label>
          <label className="check-field">
            <Checkbox
              checked={draft.autoStart}
              onCheckedChange={(checked) =>
                onChangeDraft({
                  ...draft,
                  autoStart: checked === true,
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
                type="button"
                className={draft.command.mode === mode ? "selected" : ""}
                onClick={() => {
                  if (mode !== draft.command.mode)
                    onConfirm({
                      title: "切换命令编辑方式？",
                      body: "两种方式不自动转换，切换会清空当前命令内容。",
                      label: "切换方式",
                      action: () =>
                        onChangeDraft({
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
            <Textarea
              className="code-input"
              rows={3}
              value={draft.command.text}
              placeholder={"例如：node server.js --port ${port}"}
              onChange={(e) =>
                onChangeDraft({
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
                  <Select
                    value={part.kind}
                    onValueChange={(value) =>
                      updatePart(
                        index,
                        value === "file"
                          ? {
                              kind: "file",
                              file_id: data.files[0]?.id ?? "",
                            }
                          : { kind: "text", value: "" },
                      )
                    }
                  >
                    <SelectTrigger
                      aria-label={`第 ${index + 1} 项类型`}
                      className="w-[96px] shrink-0 px-2 max-[1200px]:w-[76px]"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="text">文本</SelectItem>
                      <SelectItem value="file">文件引用</SelectItem>
                    </SelectContent>
                  </Select>
                )}
                {part.kind === "file" ? (
                  (() => {
                    const matchedFile = findImportedFile(
                      data.root,
                      data.files,
                      part.file_id,
                    );
                    const currentValue = matchedFile?.id ?? part.file_id;
                    return (
                      <Select
                        value={currentValue || EMPTY_FILE_SENTINEL}
                        onValueChange={(value) =>
                          updatePart(index, {
                            kind: "file",
                            file_id: value === EMPTY_FILE_SENTINEL ? "" : value,
                          })
                        }
                      >
                        <SelectTrigger
                          aria-label={`第 ${index + 1} 项文件`}
                          className="part-value"
                        >
                          <SelectValue placeholder="选择导入文件" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={EMPTY_FILE_SENTINEL}>
                            选择导入文件
                          </SelectItem>
                          {part.file_id && !matchedFile && (
                            <SelectItem value={part.file_id}>
                              {part.file_id}（文件缺失）
                            </SelectItem>
                          )}
                          {data.files.map((f) => (
                            <SelectItem key={f.id} value={f.id}>
                              {f.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    );
                  })()
                ) : (
                  <Input
                    className="part-value code-input text-[12px]"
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
                      type="button"
                      title="上移"
                      aria-label={`上移第 ${index + 1} 项`}
                      disabled={index === 1}
                      onClick={() => movePart(index, -1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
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
                      type="button"
                      title="移除"
                      aria-label={`移除第 ${index + 1} 项`}
                      onClick={() => {
                        if (draft.command.mode === "composed")
                          onChangeDraft({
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
                  onChangeDraft({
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
            <Input
              className="code-input"
              value={draft.workingDirectory}
              onChange={(e) =>
                onChangeDraft({
                  ...draft,
                  workingDirectory: e.target.value,
                })
              }
            />
            <Button
              icon="files"
              loading={busyAction === "chooseDir"}
              disabled={busy}
              onClick={() => void work(onChooseDirectory, "chooseDir")}
            >
              选择
            </Button>
          </div>
        </label>
        <Collapsible className="environment">
          <CollapsibleTrigger className="collapsible-summary">
            <span>
              任务环境变量{" "}
              <span className="muted">
                {Object.keys(draft.environment).length} 项 · 覆盖继承的系统环境
              </span>
            </span>
            <Icon
              name="chevron-down"
              size={14}
              className="collapsible-chevron text-muted"
            />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <EnvironmentEditor
              value={draft.environment}
              onChange={(environment) =>
                onChangeDraft({ ...draft, environment })
              }
            />
          </CollapsibleContent>
        </Collapsible>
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
                    <Input
                      aria-label={`输入变量 ${name}`}
                      value={variable.value ?? ""}
                      placeholder={
                        variable.allowEmpty ? "允许空值" : "必填，尚未赋值"
                      }
                      className="flex-1 text-[12px]"
                      onChange={(e) =>
                        onChangeDraft({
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
                    <Checkbox
                      checked={variable.allowEmpty}
                      onCheckedChange={(checked) =>
                        onChangeDraft({
                          ...draft,
                          variables: {
                            ...draft.variables,
                            [name]: {
                              ...variable,
                              allowEmpty: checked === true,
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
              {missing.length ? `${missing.length} 个变量待填写` : "运行前确认"}
            </span>
          </div>
          <pre>{previewError || preview?.command || "填写命令后在此预览"}</pre>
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
        <Button disabled={busy} onClick={onClose}>
          取消
        </Button>
        <SplitButton
          primaryAction={splitPrimaryAction}
          items={splitMenuItems}
          menuLabel="其他任务操作"
          triggerAriaLabel="展开其他任务操作"
          menuDisabled={busy}
          active={active}
        />
      </div>
    </section>
  );
}
