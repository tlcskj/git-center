# Git Center

Git Center 是一个轻量的 Windows 本地 Git 客户端，面向习惯在 IntelliJ IDEA 里审查变更和提交代码的开发者。打开本地仓库即可查看差异、按文件提交、拉取和推送，也可以查看提交分支图，在三栏编辑器里处理合并冲突。

## 安装与开始使用

当前版本为 **0.1.0**。运行应用需要 PATH 中的 Git for Windows 和 Microsoft Edge WebView2 Runtime。源码可构建 Windows x64 安装包和直接运行版。

- **安装包** 运行 `Git Center_0.1.0_x64-setup.exe`，按向导安装。
- **直接运行版** 在资源管理器中双击 `git-center.exe`。

可按下文的[从源码运行](#从源码运行)启动开发版或生成这两种文件。想先看界面，可以下载原型文件，用浏览器打开。[界面原型](git-center-ui.html)

1. 启动后，点击顶部「打开仓库」→「打开目录…」，选择已有的本地 Git 仓库。「最近打开」每项右侧的 × 只移除该条记录。
2. 在左侧勾选本次要提交的文件，右侧可切换「统一」或「并排」差异。普通提交以所选文件的当前工作区版本为准，粒度为整文件，其他文件的暂存内容会保留。
3. 填写提交信息，选择「提交」或「提交并推送」。也可以先连续提交几次，再单独点「推送」。如果提交成功但推送失败，本地提交已保存，可以单独重试推送。

## 拉取、分支与冲突

- **拉取和推送** 使用当前分支配置的远程上游。首次尚未配置时，优先使用 `origin`，其次使用唯一配置的远程，并尝试设置同名远程分支为上游。拉取采用合并策略，Git 会保留与远程更新无关的本地修改。遇到 `fetch first` 或 `non-fast-forward` 推送拒绝时，先拉取，处理可能的冲突，再推送。
- **远程认证** 由本机 Git 配置处理。HTTPS 可以通过 Git Credential Manager 按远程平台的要求授权或使用访问令牌，SSH 使用已配置的密钥。认证失败时，可先在仓库目录的终端中运行 `git fetch` 完成认证，再回到应用重试。AI API Key 与 Git 远程认证独立配置。
- **切换和合并分支** 通过顶部当前分支按钮操作。可切换到本地分支，也可从已有的远程跟踪分支创建本地分支。工作区干净时可将选中的分支合入当前分支。
- **解决冲突** 时，点击左侧冲突文件，打开「当前分支 / 合并结果 / 合入分支」三栏编辑器。文本冲突以颜色标出，可逐块或逐行接纳、追加和删除内容，也可以在处理完冲突块后编辑全文。编辑器支持全屏，每个文件处理完后点击「保存并暂存」。普通合并全部解决后，点击「完成合并提交」即可提交当前暂存区的合并结果。Rebase、cherry-pick 的后续步骤，以及子模块或目录冲突，通过 Git 命令行处理。

## 提交历史与撤销

打开「提交历史」可查看分叉、合并、本地和远程分支引用，以及每条提交的作者、时间、完整信息和文件差异。合并提交的文件差异以第一个父提交为基准。可以拖动列表与详情之间的分隔线，也可以全屏查看。

撤销适用于当前分支主线上尚未出现在本地已知远程引用中的提交。在较早的提交上选择「撤销到此提交」时，选中的提交和它之后的提交会一起撤销。该操作移动当前本地分支，保留工作区文件和暂存区内容。

## AI 提交信息（可选）

1. 点击右上角设置按钮，填写 OpenAI 兼容服务的基础地址，例如 `https://api.example.com/v1`，再填入该服务的 API Key。「模型提供方」显示的是接口协议，实际服务由基础地址决定。
2. 手动输入模型 ID，或点击「获取模型」从服务的 `/models` 列表中选择。初始模型名为 `deepseek-v4.1-flash`，最大输出 Token、差异字符上限和超时分别为 65535、6000 和 45 秒，可按服务能力调整。
3. 保存后，勾选文件并点「AI 生成」。生成信息会填入提交框，可核对和修改。可以在「生成规则」里填写团队的提交格式或语言要求。应用会把这些规则作为提示词发送给模型，规则中提及的 VS Code 配置可手动复制到该字段。

点击「AI 生成」会向所配置的服务发送生成规则与所选文件的差异，差异长度受设置中的字符上限限制。点击「获取模型」只请求模型列表并携带认证信息。API Key 按接口地址保存在 Windows 凭据管理器，其余 AI 设置保存在应用配置目录的 `ai.json`。可以直接手写提交信息，Git 操作无需配置 AI。

## 从源码运行

开发环境需要 Windows、Git for Windows、Node.js 20.19+（20.x）或 22.12+、Rust stable（Windows MSVC）、Visual Studio C++ Build Tools 的 C++ 桌面开发组件（含 Windows SDK），以及 WebView2 Runtime。[Tauri 的 Windows 环境说明](https://v2.tauri.app/start/prerequisites/#windows)

在项目根目录运行以下命令启动桌面开发版。

```powershell
npm ci
npm run tauri dev
```

前端构建与后端测试使用以下命令。

```powershell
npm run build
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

运行 `npm run tauri build` 生成发布版。使用默认 Cargo 构建目录时，文件位于以下路径。

| 文件 | 路径 |
| --- | --- |
| 直接运行版 | `src-tauri/target/release/git-center.exe` |
| x64 安装包 | `src-tauri/target/release/bundle/nsis/Git Center_0.1.0_x64-setup.exe` |

如果构建时指定了 `CARGO_TARGET_DIR`，则从该目录查找 `release/`。本项目最近一次本地打包使用了 `src-tauri/target/ai-settings/`，因此现有 EXE 位于 `src-tauri/target/ai-settings/release/`，安装包位于其 `bundle/nsis/` 子目录。

## 参与贡献

欢迎通过 Issue 反馈问题或讨论功能。反馈时请附上 Git Center、Windows 和 Git 的版本、复现步骤及错误详情。涉及仓库地址、令牌或私有代码时，请先替换成脱敏示例。

前端使用 Vite 和原生 TypeScript，桌面端使用 Tauri 2、Rust 和 WebView2，由 Rust 调用本机 Git。前端入口是 [index.html](index.html) 和 [src/main.ts](src/main.ts)，后端命令注册在 [src-tauri/src/main.rs](src-tauri/src/main.rs)，目录职责和验证约定见 [AGENTS.md](AGENTS.md)。提交 PR 时，请说明改动和验证方法。涉及拉取、推送或冲突时，可用临时仓库与本地裸仓库复现。

## 许可证

项目的开源许可证待确认。
