# Script Hub

使用 Tauri 2、React、TypeScript 和 Vite 构建的本机任务管理桌面应用，以 Windows 为首版验收目标。

- 任务新增、编辑、复制、删除和搜索；完整命令与组合编辑两种方式。
- 自动识别任务输入变量，提供最终命令、工作目录及环境覆盖预览。
- 任务启动、停止、重启、任务自动启动；每个任务同时最多一个运行实例。
- 实时区分标准输出与错误输出，支持复制、筛选、清空、历史查看及启动配置快照。
- 导入任意普通文件，保留独立副本，支持引用保护、原路径替换和打开所在目录。
- 用户可编辑的版本化 JSON，外部修改冲突处理、有效备份及损坏恢复。
- 单实例、系统托盘、关闭窗口隐藏、明确退出时停止任务树；可选应用开机启动。

产品行为依据 [设计记录](docs/design.md)、[领域术语](GLOSSARY.md) 和 [ADR](docs/adr/)。配置字段、底层执行机制及验收方法见 [实现与验收说明](docs/implementation.md)。

## 开发

需要 Node.js 22.18+、pnpm 12.15.0、Rust 稳定版，以及当前系统的 Tauri 原生依赖。Windows 需要 Microsoft C++ Build Tools 和 WebView2；Linux 桌面运行需要图形会话与系统托盘支持。

```sh
pnpm install --frozen-lockfile
pnpm tauri dev
```

`pnpm tauri dev` 默认启用隔离（独立单实例标识 `com.scripthub.desktop.dev`、窗口与托盘 `Script Hub (Dev Isolated)`、数据目录 `~/.script-hub-dev/`），可与常驻正式版并行运行；也可通过环境变量覆盖数据目录或关闭隔离：

```sh
# Linux / macOS
# 指定自定义数据目录（仍保持隔离）
SCRIPT_HUB_DATA_DIR=/path/to/script-hub-dev pnpm tauri dev
# 关闭隔离，复用正式版数据目录与单实例锁
SCRIPT_HUB_DEV_ISOLATED=0 pnpm tauri dev
```

```powershell
# Windows PowerShell
# 指定自定义数据目录（仍保持隔离）
$env:SCRIPT_HUB_DATA_DIR="D:\script-hub-dev"; pnpm tauri dev
# 关闭隔离，复用正式版数据目录与单实例锁
$env:SCRIPT_HUB_DEV_ISOLATED="0"; pnpm tauri dev
```

仅预览界面：

```sh
pnpm dev
```

前端默认地址为 `http://localhost:1420`。浏览器模式会明确显示预览提示，本机命令、文件与配置操作需要通过桌面应用使用。

## 检查与构建

```sh
# 前端领域测试
pnpm test

# TypeScript 检查和前端生产构建
pnpm build

# Rust 编译、测试和静态检查
cargo check --manifest-path src-tauri/Cargo.toml --locked
cargo test --manifest-path src-tauri/Cargo.toml --locked --lib
cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings

# 格式检查
pnpm format:check
cargo fmt --manifest-path src-tauri/Cargo.toml --check

# 在目标系统构建桌面应用及安装包
pnpm tauri build

# 本地快速构建（跳过完整 LTO、启用并行与增量编译，产物位于 src-tauri/target/release-fast/）
pnpm tauri build -- --profile release-fast
pnpm tauri build --no-bundle -- --profile release-fast
```

本地构建的安装包输出位于 `src-tauri/target/release/bundle/`（使用 `release-fast` 时位于 `src-tauri/target/release-fast/bundle/`）。桌面交互的人工验收清单位于实现说明中。

## 发布 Windows 安装包与自动更新

更新 `src-tauri/tauri.conf.json` 中的版本号并提交后，确保仓库 Actions Secrets 已配置 `TAURI_SIGNING_PRIVATE_KEY`（如私钥设置了密码，需同时配置 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`），再推送对应的 `v*` 标签，例如 `v0.1.0`。GitHub Actions 会创建对应的 GitHub Release，并上传 Windows x64 的 `*-setup.exe` 安装包、`.sig` 签名文件与 `latest.json` 更新清单。

```sh
git tag v0.1.0
git push origin v0.1.0
```

应用在启动时以及“应用设置 -> 版本与更新”中会从 GitHub Releases 的 `latest.json` 检查更新；点击安装后会在下载验签完成时先停止全部受管任务，再自动安装并重启。

## 数据

数据根目录固定为用户主目录下的 `.script-hub/`（`pnpm tauri dev` 默认隔离到 `.script-hub-dev/` 与 `com.scripthub.desktop.dev`，窗口与托盘标识为 `Script Hub (Dev Isolated)`，并跳过修改系统开机启动项；设置 `SCRIPT_HUB_DATA_DIR` 可指定自定义隔离目录，设置 `SCRIPT_HUB_DEV_ISOLATED=0` 可关闭隔离并复用 `.script-hub/` 与 `Script Hub (Dev)` 标识）：

```text
.script-hub/
  config.json             # 应用设置、任务、输入变量、文件引用
  config.backup.json      # 上一份有效配置
  runs.json               # 独立的运行状态与配置快照
  files/<文件ID>/<原文件名>
  workspaces/<任务ID>/
  logs/<运行实例ID>.jsonl
```

每个任务保留最近 20 次运行记录，每次最多 10 MB 日志。输入变量的赋值按普通文本保存；不提供敏感变量类型。手动修改配置后，请先停止全部任务，再在应用设置中重新加载。

## 源码

- `src/App.tsx`：任务、文件、设置和运行输出界面。
- `src/domain.ts`：前端类型、变量识别与日志读取。
- `src-tauri/src/model.rs`：配置模型、校验与命令生成。
- `src-tauri/src/storage.rs`：原子写入、备份、冲突及恢复。
- `src-tauri/src/hub.rs`：运行生命周期、历史、日志与文件管理。
- `src-tauri/src/process.rs`、`windows_process.rs`：平台进程管理。
- `src-tauri/src/updater.rs`：GitHub Release 更新检查、签名校验与停机后安装。
- `src-tauri/src/lib.rs`：Tauri 命令、托盘、单实例和应用开机启动。

当前应用标识为 `com.scripthub.desktop`；发布前请按实际归属修改。
