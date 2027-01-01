# Script Hub

基于 Tauri 2、React 和 TypeScript 的本机桌面工具（以 Windows 为主要目标平台），用于管理命令行任务、导入脚本文件和快捷链接。

配置示例见 [config.example.json](config.example.json)，术语见 [GLOSSARY.md](GLOSSARY.md)。

## 功能

- **任务管理**：完整命令与组合编辑两种方式，支持 `${变量}` 输入变量、命令预览、拖拽排序、实时日志与历史记录。
- **快捷链接**：管理 `http`/`https` 网址，支持独立窗口复用、系统浏览器打开和系统托盘菜单。
- **导入文件**：将本机文件复制到 `files/` 目录供任务引用，支持覆盖、替换和引用保护。
- **配置与托盘**：直接编辑版本化 JSON 配置，支持冲突检测与备份恢复；单实例运行、托盘常驻、轻量模式与自动更新。

## 开发

需要 Node.js 22.18+、pnpm 12.15.0、Rust 稳定版（Edition 2024）及当前系统的 Tauri 原生依赖。

```sh
pnpm install --frozen-lockfile
pnpm tauri dev
```

`pnpm tauri dev` 默认隔离到 `~/.script-hub-dev/`，可与正式版并行运行。可用 `SCRIPT_HUB_DATA_DIR` 指定目录，或设 `SCRIPT_HUB_DEV_ISOLATED=0` 复用正式版数据目录。

仅预览界面（模拟数据）：

```sh
pnpm dev
```

## 检查与构建

```sh
pnpm test
pnpm typecheck
pnpm format:check
pnpm build

cargo test --manifest-path src-tauri/Cargo.toml --locked --lib
cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings
cargo fmt --manifest-path src-tauri/Cargo.toml --check

pnpm tauri build
```

本地快速打包可用 `pnpm tauri build -- --profile release-fast`。

## 数据目录

默认位于 `~/.script-hub/`：

```text
.script-hub/
  config.json         # 设置、任务与快捷链接
  config.backup.json  # 上一份有效配置
  runs.json           # 运行状态与启动快照
  files/              # 导入文件（平铺目录）
  workspaces/         # 任务默认工作目录
  logs/               # 运行输出日志
```

手动修改 `config.json` 后，先停止全部任务，再在“应用设置”中重新加载。

## 发布

版本号以 `package.json` 为单一来源（`src-tauri/tauri.conf.json`、前端回退版本与 [release.yml](.github/workflows/release.yml) 都会自动读取；`src-tauri/Cargo.toml` 可选同步）。更新并提交后，确保已配置 `TAURI_SIGNING_PRIVATE_KEY`（如有密码还需 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`），推送 `v*` 标签即可构建并发布 Windows 安装包与更新清单：

```sh
git tag v0.2.0
git push origin v0.2.0
```
