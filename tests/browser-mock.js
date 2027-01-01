// UI test fixture only. Native execution is tested separately in hub.rs.
(() => {
  window.isTauri = true;
  const callbacks = new Map();
  let callbackId = 0;
  let config = {
    version: 1,
    settings: { launchAtLogin: false, lightweightMode: true },
    tasks: [
      {
        id: "example-task",
        name: "本地开发服务",
        command: {
          mode: "direct",
          text: "node server.js --port ${port} $${literal}",
        },
        workingDirectory:
          "C:\\Users\\test\\.script-hub\\workspaces\\example-task",
        environment: {},
        variables: { port: { value: "3000", allowEmpty: false } },
        autoStart: false,
      },
    ],
    links: [
      {
        id: "example-link",
        name: "本地开发后台",
        url: "http://localhost:3000",
        showInTray: true,
      },
    ],
  };
  let files = [];
  const runs = [];
  const output = new Map();
  window.__hubTest = { calls: [], conflict: false };
  function substitute(text, variables) {
    return text.replace(
      /\$\$\{([A-Za-z_][A-Za-z_0-9]*)\}|\$\{([A-Za-z_][A-Za-z_0-9]*)\}/g,
      (_, escaped, name) =>
        escaped
          ? "${" + escaped + "}"
          : (variables[name]?.value ?? "${" + name + "}"),
    );
  }
  window.__TAURI_INTERNALS__ = {
    transformCallback(fn) {
      const id = ++callbackId;
      callbacks.set(id, fn);
      return id;
    },
    unregisterCallback(id) {
      callbacks.delete(id);
    },
    async invoke(command, args = {}) {
      window.__hubTest.calls.push({ command, args: structuredClone(args) });
      switch (command) {
        case "snapshot":
          return structuredClone({
            config,
            files,
            runs,
            root: "C:\\Users\\test\\.script-hub",
            configError: null,
            runtimeError: null,
          });
        case "import_file": {
          const name =
            String(args.source ?? "")
              .split(/[\\/]/)
              .pop() || "";
          const exists = files.some(
            (f) => f.id.toLowerCase() === name.toLowerCase(),
          );
          if (exists && !args.overwrite) {
            throw new Error(`FILE_EXISTS：${name}`);
          }
          if (!exists) {
            files.push({ id: name, name });
          }
          return;
        }
        case "delete_file": {
          const referenced = config.tasks.some(
            (t) =>
              t.command.mode === "composed" &&
              t.command.parts.some(
                (p) =>
                  p.kind === "file" &&
                  p.file_id.toLowerCase() === String(args.fileId).toLowerCase(),
              ),
          );
          if (referenced) {
            throw new Error(
              "请先解除所有任务对该文件的引用，并停止引用它的运行实例",
            );
          }
          files = files.filter(
            (f) => f.id.toLowerCase() !== String(args.fileId).toLowerCase(),
          );
          return;
        }
        case "open_directory":
          return;
        case "open_link":
        case "open_link_external":
          if (!config.links.some((link) => link.id === args.linkId)) {
            throw new Error("未找到对应的快捷链接");
          }
          return;
        case "save_config":
          if (window.__hubTest.conflict && !args.overwrite)
            throw new Error("CONFIG_CONFLICT：外部修改");
          config = structuredClone(args.config);
          window.__hubTest.conflict = false;
          return;
        case "preview_command": {
          const task = args.task;
          const command =
            task.command.mode === "direct"
              ? task.command.text
              : task.command.parts
                  .map((p) =>
                    p.kind === "file" ? '"C:\\test\\file.py"' : p.value,
                  )
                  .join(" ");
          return {
            command: substitute(command, task.variables),
            workingDirectory: substitute(task.workingDirectory, task.variables),
            environment: task.environment,
            variableNames: [],
          };
        }
        case "run_task": {
          const task = config.tasks.find((t) => t.id === args.taskId);
          if (args.action === "stop") {
            const run = runs.find((r) => r.taskId === args.taskId);
            run.status = "stopped";
            run.endedAt = Date.now();
            return;
          }
          const run = {
            id: crypto.randomUUID(),
            taskId: task.id,
            taskName: task.name,
            snapshot: structuredClone(task),
            preview: {
              command: task.command.text,
              workingDirectory: task.workingDirectory,
              environment: task.environment,
            },
            status: "running",
            startedAt: Date.now(),
            endedAt: null,
            exitCode: null,
            pid: 1234,
            message: null,
            truncated: false,
          };
          runs.unshift(run);
          output.set(
            run.id,
            JSON.stringify({
              stream: "stdout",
              text: "服务已启动\nListening on port 3000\n",
              at: Date.now(),
            }) +
              "\n" +
              JSON.stringify({
                stream: "stderr",
                text: "示例错误输出\n",
                at: Date.now(),
              }) +
              "\n",
          );
          return;
        }
        case "read_output":
          return output.get(args.runId) ?? "";
        case "clear_output":
          output.set(args.runId, "");
          return;
        case "reload_config":
          return;
        case "plugin:app|version":
          return window.__hubTest.version ?? "0.0.0-dev";
        case "check_update":
          return window.__hubTest.update ?? null;
        case "install_update":
          return;
        case "plugin:event|listen":
          return args.handler;
        case "plugin:event|unlisten":
          return;
        default:
          throw new Error("UI fixture has no handler for " + command);
      }
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
})();
