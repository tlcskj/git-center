# Git Center 项目交接

## 产品与当前版本

Git Center 是一个轻量的 Windows 本地 Git 提交工具。用户希望复用 IDEA 的提交体验，减少为提交代码而启动 IDEA 的次数。当前版本为 **1.0.1**，使用 **Tauri 2、Rust、WebView2、Vite 和原生 TypeScript**。Git 操作由 Rust 调用 PATH 中的 Git for Windows。

用户已确认当前紫色 AI-Native 界面。工作区采用白色圆角卡片、浅灰背景和紫色主按钮。提交历史沿用 IDEA 提交图的表达方式，通过连续轨道显示分叉、合并和分支引用。已确认的交互原型在 [git-center-ui.html](git-center-ui.html)，实际桌面应用的页面入口是 [index.html](index.html)。修改桌面端功能时，从实际入口追踪。

## 当前功能与行为

- **仓库与 diff**：原生目录选择、最近仓库、当前分支、待推送计数、手动刷新。按文件勾选，支持统一和并排 diff。打开历史或切换当前预览文件与勾选状态相互独立。
- **拉取、提交与推送**：可拉取当前分支的上游更新。没有上游时优先绑定 origin，其次绑定唯一配置的远程；拉取固定使用 merge，并复用已有冲突编辑器处理冲突。无冲突时会保留与远端改动无关的本地工作区修改。「提交并推送」是主按钮，也可先连续提交、最后一起推送。按整文件提交所选路径的当前工作区版本，验证时确认未选中的暂存内容得以保留。提交成功后若推送失败，界面保留提交结果和推送错误，可以单独重试推送。
- **推送目标**：已有上游时使用其配置。首次推送优先使用 origin，其次使用唯一配置的远程。分离 HEAD 时无法推送。
- **分支与冲突**：顶部可切换本地分支或检出已有的远程跟踪分支，工作区干净时可发起合并。冲突编辑器展示 Git 暂存区的两侧版本和工作区结果，支持选择一侧或编辑 UTF-8 文本，再暂存结果。普通合并可以在应用内提交整个暂存区。Rebase、cherry-pick 等操作的后续步骤由 Git 完成。子模块和目录冲突通过 Git 处理。
- **提交历史**：读取真实父提交、本地与远程引用、作者、时间及提交信息，每页读取 100 条。选择提交可以逐文件查看 diff。合并提交的文件列表和 diff 以第一个父提交为基准。
- **AI 生成**：用户原先使用 IDEA 的 Go Commit AI。应用支持 OpenAI 兼容接口，默认模型为 `deepseek-v4.1-flash`。设置窗可以读取当前接口的 `/models` 列表并下拉选择模型，API Key 默认遮挡并可通过眼睛按钮切换显隐。生成规则带有完整默认值，最大输出 Token、diff 字符上限和超时默认分别为 65535、6000 和 45 秒。点击「AI 生成」后才会发送所选文件的 diff，结果填入可编辑的提交框。API Key 按接口地址存于 Windows 凭据管理器，普通设置保存到应用配置目录下的 `ai.json`。
- **范围**：1.0.1 支持整文件勾选。同一文件内按改动块拆分提交的需求尚未确认。

## 代码入口

| 路径 | 职责 |
| --- | --- |
| [index.html](index.html)、[src/styles.css](src/styles.css) | 桌面应用布局、工作区、历史窗口和 AI 设置样式 |
| [src/main.ts](src/main.ts) | 前端状态、事件处理、Tauri 命令调用与错误提示 |
| [src/repository-dialogs.ts](src/repository-dialogs.ts) | 分支选择、切换、合并和冲突编辑器 |
| [src/diff.ts](src/diff.ts) | Git patch 解析、行号与统一／并排渲染 |
| [src/graph.ts](src/graph.ts) | 按父提交关系绘制历史分支轨道 |
| [src-tauri/src/main.rs](src-tauri/src/main.rs) | Tauri 命令及 Rust 后端入口 |
| [src-tauri/src/git.rs](src-tauri/src/git.rs) | Git 进程、仓库状态、diff、提交、推送与历史 |
| [src-tauri/src/git/conflict.rs](src-tauri/src/git/conflict.rs) | 读取冲突版本、保存合并结果和暂存 |
| [src-tauri/src/ai.rs](src-tauri/src/ai.rs) | AI 设置、凭据存取与兼容接口请求 |
| [src-tauri/tauri.conf.json](src-tauri/tauri.conf.json) | 窗口、安全策略和 Windows NSIS 打包配置 |

修改功能时，可以从 `src/main.ts` 中的 `invoke(...)` 追到 `src-tauri/src/main.rs` 的同名命令，再定位 Git 或 AI 逻辑。调整 Rust 返回值或请求字段时，同步检查 TypeScript 接口和序列化字段名。

## 开发与验证

创建临时仓库、文件或桌面测试配置前，使用 [cleanup-test-artifacts](.agents/skills/cleanup-test-artifacts/SKILL.md)。测试结束或失败后自动清理本次测试产物。

环境要求和用户操作见 [README.md](README.md)。在项目根目录执行以下命令。

| 命令 | 用途 |
| --- | --- |
| `npm ci` | 安装前端与 Tauri CLI 依赖 |
| `npm run build` | 检查 TypeScript 类型并生成前端资源 |
| `npm run tauri dev` | 启动开发版 Windows 应用 |
| `cargo check --manifest-path src-tauri/Cargo.toml` | 检查 Rust 后端 |
| `cargo test --manifest-path src-tauri/Cargo.toml` | 运行 Rust 后端单元测试 |
| `npm run tauri build` | 生成发布版及 NSIS 安装包 |

本工作区首次构建时使用了 `.toolchain/` 内的 Rust。若系统 PATH 找不到 Cargo 且该目录存在，可在当前 PowerShell 会话中设置以下环境变量。

~~~powershell
$env:RUSTUP_HOME = Join-Path $PWD '.toolchain/rustup'
$env:CARGO_HOME = Join-Path $PWD '.toolchain/cargo'
$env:Path = (Join-Path $env:CARGO_HOME 'bin') + ';' + $env:Path
~~~

1.0.1 的 x64 NSIS 安装包通常位于 `src-tauri/target/release/bundle/nsis/Git Center_1.0.1_x64-setup.exe`。发布版已确认能够启动。用隔离仓库和本地远端验证了首次提交、中文文件名、按文件提交时保留其他暂存内容、diff、历史和推送。拉取相关测试覆盖首次无上游自动绑定、保留无关工作区修改和合并冲突状态。AI 模型列表解析、字符串模型去重和旧接口地址兼容有 Rust 单元测试，设置窗已用本地 mock `/models` 接口验证获取、下拉选择和密钥显隐。一次空闲采样中，应用与 WebView2 子进程合计约 120 MiB 私有工作集。真实 AI 接口、大型仓库表现、打开仓库后的内存和切换 diff 的响应仍待实测。涉及 Git 写入的回归验证可以使用独立测试仓库和本地裸仓库。
