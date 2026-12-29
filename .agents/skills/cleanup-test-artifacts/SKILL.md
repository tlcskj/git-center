---
name: cleanup-test-artifacts
description: 在 Git Center 项目进行克隆验证、临时 Git 仓库测试或桌面冒烟测试时，隔离本次测试生成的文件，并在测试结束后自动清理。
---

# 测试产物清理

- 在开始测试前确定哪些产物需要交付。测试仓库、模拟数据、临时日志、快捷方式和测试用 WebView2 配置放入为本次测试新建的系统临时目录。把需要交付的截图、日志或发布包保存到约定的位置。
- 能在一次命令内完成的测试，使用 [run-test.mjs](scripts/run-test.mjs)。测试命令从环境变量 `GIT_CENTER_TEST_DIR` 读取独立临时目录，在当前工作目录运行。脚本在命令退出后清理临时目录并返回测试退出码。
- 跨工具的桌面测试应记录本次创建的临时目录和启动的测试进程。测试完毕或收到停止信号后，在授权范围内结束自己启动的测试进程，核对临时目录的绝对路径和归属，再清理并确认目录已消失。若强制中断导致清理未执行，恢复任务时检查已记录的路径。若文件仍被占用，报告具体路径。
- 清理范围限于当前测试明确创建的临时产物。保留用户文件、已有仓库、源码、依赖、可复用构建缓存和交付物。避免通过全仓库扫描、通配符删除或 Git 忽略状态推断文件可以删除。发现符号链接或目录联接时，保留该目录并报告具体路径。

~~~powershell
node ./.agents/skills/cleanup-test-artifacts/scripts/run-test.mjs powershell.exe -NoProfile -Command 'git init --bare --initial-branch=main $env:GIT_CENTER_TEST_DIR'
~~~
