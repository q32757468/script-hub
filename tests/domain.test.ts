import { test } from "node:test";
import assert from "node:assert/strict";
import {
  variableNames,
  normalizeTask,
  reorderTasks,
  reorderLinks,
  validateLinkInput,
  active,
  duration,
  parseOutput,
  defaultWorkspacePath,
  sameWorkspacePath,
  sameFileId,
  findImportedFile,
  missingTaskFiles,
  classifyTaskWorkspaceDeletion,
  formatBytes,
  updateProgressPercent,
  updateStageText,
  type Link,
  type Run,
  type Task,
} from "../src/domain.ts";
const task: Task = {
  id: "example",
  name: "example",
  autoStart: false,
  command: {
    mode: "direct",
    text: "node ${program} --name ${Name} ${program} $${literal} ${2bad}",
  },
  workingDirectory: "${directory}",
  environment: { VALUE: "${name}" },
  variables: {
    name: { value: "${inner}", allowEmpty: false },
    obsolete: { value: "old", allowEmpty: true },
  },
};
test("variable discovery is case sensitive, shared, escaped and spans supported fields", () => {
  assert.deepEqual(variableNames(task), [
    "Name",
    "directory",
    "name",
    "program",
  ]);
  const normalized = normalizeTask(task);
  assert.equal(normalized.variables.name.value, "${inner}");
  assert.equal(normalized.variables.program.value, null);
  assert.equal(normalized.variables.program.allowEmpty, false);
  assert.equal(normalized.variables.obsolete, undefined);
});
test("file references are excluded and program/text parts are discovered", () => {
  assert.deepEqual(
    variableNames({
      ...task,
      workingDirectory: "workspace",
      environment: {},
      command: {
        mode: "composed",
        parts: [
          { kind: "program", value: "${exe}" },
          { kind: "file", file_id: "${not_a_variable}" },
          { kind: "text", value: "${arg} $${escaped}" },
        ],
      },
    }),
    ["arg", "exe"],
  );
});
test("abnormal and stopping states still reserve the task instance", () => {
  for (const state of ["starting", "running", "stopping", "abnormal"])
    assert.equal(active(state), true);
  for (const state of [
    "succeeded",
    "failed",
    "interrupted",
    "stopped",
    undefined,
  ])
    assert.equal(active(state), false);
});
test("duration freezes at the end time", () => {
  const run = { startedAt: 1000, endedAt: 62000 } as Parameters<
    typeof duration
  >[0];
  assert.equal(duration(run, 1000000), "1 分 1 秒");
});

test("an incomplete output record does not hide the rest of the run", () => {
  const output = parseOutput(
    JSON.stringify({ stream: "stdout", text: "readable", at: 1 }) +
      '\n{"stream":',
  );
  assert.equal(output[0].text, "readable");
  assert.equal(output[1].stream, "stderr");
  assert.match(output[1].text, /损坏/);
});

test("workspace path matching and deletion classification handle default, shared, custom, and unsaved tasks", () => {
  const winRoot = "C:\\Users\\alice\\.script-hub";
  const defaultDir = defaultWorkspacePath(winRoot, "t1");
  assert.equal(defaultDir, "C:\\Users\\alice\\.script-hub\\workspaces\\t1");
  assert.equal(
    sameWorkspacePath(
      winRoot,
      "c:/users/alice/.script-hub/workspaces/t1/",
      defaultDir,
    ),
    true,
  );
  assert.equal(
    sameWorkspacePath("/home/alice/.script-hub", "/tmp/Work", "/tmp/work"),
    false,
  );

  const savedDefault: Task = {
    ...task,
    id: "t1",
    workingDirectory: defaultDir,
  };
  const savedCustom: Task = {
    ...task,
    id: "t2",
    workingDirectory: "D:\\Projects\\app",
  };
  const sharedHolder: Task = {
    ...task,
    id: "t3",
    workingDirectory: "c:/users/alice/.script-hub/workspaces/t1",
  };

  assert.equal(
    classifyTaskWorkspaceDeletion(winRoot, [savedDefault], "unsaved-id")
      .outcome,
    "unsaved",
  );
  assert.equal(
    classifyTaskWorkspaceDeletion(winRoot, [savedDefault, savedCustom], "t1")
      .outcome,
    "delete",
  );
  assert.equal(
    classifyTaskWorkspaceDeletion(winRoot, [savedDefault, savedCustom], "t2")
      .outcome,
    "custom",
  );
  assert.equal(
    classifyTaskWorkspaceDeletion(winRoot, [savedDefault, sharedHolder], "t1")
      .outcome,
    "shared",
  );

  const activeRun = {
    id: "r1",
    taskId: "t2",
    taskName: "other",
    snapshot: { ...savedCustom, workingDirectory: defaultDir },
    preview: {
      command: "echo",
      workingDirectory: defaultDir,
      environment: {},
    },
    status: "running",
    startedAt: 1,
    endedAt: null,
    exitCode: null,
    pid: 1,
    message: null,
    truncated: false,
  } satisfies Run;
  assert.equal(
    classifyTaskWorkspaceDeletion(winRoot, [savedDefault, savedCustom], "t1", [
      activeRun,
    ]).outcome,
    "shared",
  );
});

test("update progress formatting handles download percentages and lifecycle stages", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(1536), "1.5 KB");
  assert.equal(formatBytes(2 * 1024 * 1024), "2.0 MB");

  assert.equal(updateProgressPercent(null), null);
  assert.equal(
    updateProgressPercent({ stage: "downloading", downloaded: 50, total: 200 }),
    25,
  );
  assert.equal(
    updateProgressPercent({
      stage: "downloading",
      downloaded: 50,
      total: null,
    }),
    null,
  );
  assert.equal(
    updateProgressPercent({ stage: "stopping", downloaded: 50, total: 200 }),
    100,
  );

  assert.match(
    updateStageText({
      stage: "downloading",
      downloaded: 1024 * 1024,
      total: 4 * 1024 * 1024,
    }),
    /25%.*1\.0 MB \/ 4\.0 MB/,
  );
  assert.match(
    updateStageText({ stage: "stopping", downloaded: 100, total: 100 }),
    /停止运行中的任务/,
  );
});

test("flat file id matching and missing task file detection respect platform casing", () => {
  const winRoot = "C:\\Users\\alice\\.script-hub";
  const posixRoot = "/home/alice/.script-hub";
  const files = [
    { id: "Run.py", name: "Run.py" },
    { id: "helper.js", name: "helper.js" },
  ];

  assert.equal(sameFileId(winRoot, "run.py", "Run.py"), true);
  assert.equal(sameFileId(posixRoot, "run.py", "Run.py"), false);
  assert.equal(findImportedFile(winRoot, files, "run.py")?.id, "Run.py");
  assert.equal(findImportedFile(posixRoot, files, "run.py"), undefined);

  const composedTask: Task = {
    ...task,
    command: {
      mode: "composed",
      parts: [
        { kind: "program", value: "python" },
        { kind: "file", file_id: "run.py" },
        { kind: "file", file_id: "missing.py" },
        { kind: "file", file_id: "missing.py" },
      ],
    },
  };
  assert.deepEqual(missingTaskFiles(winRoot, composedTask, files), [
    "missing.py",
  ]);
  assert.deepEqual(missingTaskFiles(posixRoot, composedTask, files), [
    "run.py",
    "missing.py",
  ]);
});

test("reorderTasks moves tasks cleanly and returns the original array for no-ops", () => {
  const tasks: Task[] = ["a", "b", "c", "d"].map((id) => ({
    ...task,
    id,
    name: `task-${id}`,
  }));

  const down = reorderTasks(tasks, "a", "c");
  assert.deepEqual(
    down.map((t) => t.id),
    ["b", "c", "a", "d"],
  );
  assert.deepEqual(
    tasks.map((t) => t.id),
    ["a", "b", "c", "d"],
  );

  const up = reorderTasks(tasks, "d", "b");
  assert.deepEqual(
    up.map((t) => t.id),
    ["a", "d", "b", "c"],
  );

  assert.equal(reorderTasks(tasks, "b", "b"), tasks);
  assert.equal(reorderTasks(tasks, "missing", "b"), tasks);
  assert.equal(reorderTasks(tasks, "a", "missing"), tasks);
});

test("reorderLinks and validateLinkInput enforce safe http/https URLs and names", () => {
  const links: Link[] = ["a", "b", "c"].map((id) => ({
    id,
    name: `link-${id}`,
    url: `http://localhost:300${id === "a" ? 1 : id === "b" ? 2 : 3}`,
    showInTray: true,
  }));
  assert.deepEqual(
    reorderLinks(links, "c", "a").map((item) => item.id),
    ["c", "a", "b"],
  );
  assert.equal(reorderLinks(links, "a", "a"), links);

  assert.deepEqual(validateLinkInput("后台", "http://localhost:3000"), {
    nameError: null,
    urlError: null,
    hasCredentials: false,
  });
  assert.deepEqual(
    validateLinkInput("内网", "https://user:pass@example.com/app"),
    {
      nameError: null,
      urlError: null,
      hasCredentials: true,
    },
  );
  assert.ok(validateLinkInput("   ", "https://example.com").nameError);
  assert.ok(validateLinkInput("bad\nname", "https://example.com").nameError);
  for (const invalid of [
    "",
    "example.com",
    "javascript:alert(1)",
    "file:///etc/passwd",
    "http://tauri.localhost/index.html",
    "https://sub.ipc.localhost./x",
    "https://asset.localhost/",
    "http://example.com/\nbar",
  ]) {
    assert.ok(
      validateLinkInput("测试", invalid).urlError,
      `expected error for ${invalid}`,
    );
  }
});
