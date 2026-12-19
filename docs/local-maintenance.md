# 本地维护与上游同步

维护仓库：https://github.com/ppyang010/dsh-prompt-history

上游仓库：https://github.com/Xiaofei-fei/dsh-prompt-history

本地 `origin` 指向维护仓库，`upstream` 指向上游。Prompt History 继续以本仓库的 `link:` 来源安装；不要直接修改 desktop 安装副本。用 `git status -sb` 核对本地改动和跟踪分支状态。

## 当前架构

Prompt History 在 DSH 原生选文菜单中提供「复制／引用／打开侧聊」。「引用」仍创建 PH 笔记并支持评论；「打开侧聊」调用独立 Side Chat 的客户端服务，传入当前会话与选文，沿用其原生侧聊界面和上下文处理。没有 DOM 识别或代点浮窗逻辑。

Side Chat 独立安装本地包 `1.2.2-ph.2`，以原作者 `acb3e67`（1.2.2）为基线，仅增加客户端服务和关闭状态修复。补丁脚本、测试及文档都放在 PH 仓库中；生成的上游源码和安装包放在忽略的 `.artifacts/`，无需维护第二个 fork。

接口及卸载回退说明见 `side-chat-public-api-check.md`。保留旧引用笔记、历史和偏好，不为隐藏入口清空存储。旧 `sideChatDomCompat` 偏好键保留，只用于沿用集成开关设置。

## 同步 Prompt History 上游

先确认工作区无未提交修改，再在临时分支合并上游：

```sh
git fetch upstream
git switch -c sync/upstream-review
git merge upstream/main
npm run typecheck
npm run test:unit
npm run build
```

保留原生菜单、PH 笔记引用、自有侧聊按钮与输入栏按钮位置。检查上游是否已有等价功能，避免重复注册。通过测试后再合并到实际维护分支；构建通过不等于 desktop 实机交互验证通过。

## 重建 Side Chat 维护包

在隔离目录解出干净的上游 `acb3e67`，不要覆盖原 Side Chat 工作区的未提交改动。从本仓库执行：

```sh
node scripts/prepare-side-chat.mjs /绝对路径/干净上游源码
```

然后在该上游源码副本中执行：

```sh
npm install --ignore-scripts --legacy-peer-deps --package-lock=false
npm test
npm pack --ignore-scripts
```

`prepare-side-chat.mjs` 组合两个补丁：

1. `side-chat-close-fix.mjs` 移除挂载/切换会话时强制打开 Better Sidebar 标签的 effect；保留主动打开。
2. `side-chat-client-api.mjs` 发布 `sideChatActions` v1 服务，调用现有 `openSide` 并返回成功/失败结果；按菜单持有状态暂停/恢复自带浮窗。

补丁要求包名、版本与所有源码锚点匹配，未知版本或重复应用会拒绝。升级上游时先看是否已经提供同等服务或修复自动重开，不要盲目套用。

本地稳定安装包：`~/.dsh/repair-backups/native-selection-menu-20261113/dsh-side-chat-1.2.2-ph.2.tgz`。通过 DSH 插件管理器安装，之后核对实际包版本、前后端字节和启用状态；不要仅凭安装命令成功断言已替换。

## 验证与回退

2026-11-13：Prompt History 类型检查、15 项测试与构建通过；Side Chat 上游全套 41 项测试通过。新增测试执行真实 Cordis 服务生命周期以及上游真实打开函数，覆盖独立按钮、完整选文传递、失败/重试、重复点击、热卸载/重载、关闭集成后回退及迟到结果。前次自动重开回归继续保留。

浏览器访问桌面页面曾返回 `Browser access is disabled`，没有绕过限制；安装后需刷新 desktop，再人工验证选文与打开侧聊的效果。

旧包和配置保存在 `~/.dsh/repair-backups/native-selection-menu-20261113/`。原始 `dsh-side-chat-upstream-1.2.2.tgz`、只含关闭修复的 `dsh-side-chat-1.2.2-ph.1.tgz` 均保留。用插件管理器恢复旧包后，新 PH 检测不到服务会撤回自有按钮，旧 Side Chat 自带入口恢复；原始 1.2.2 会恢复自动重开问题。不要覆盖整个 profile 配置，以免丢失其他插件后续更改。
