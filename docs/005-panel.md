# 005 界面

在 DeepSeek Harness Web 的侧栏打开「项目任务」，面板有「项目任务」「设置」「记忆系统」「分支 / worktree」四个标签页。任务标签页监督 Router、Worker 和分支；设置标签页用底部同一个「保存」按钮保存 worker 模型、并发与存档上限，以及 Dream 的全局自动间隔、参与模式和名单，Dream 区中间是可滚动的整理日志终端，底部是手动整理项目选择器；记忆系统标签页用搜索框和内容类型计数本地过滤当前项目的记忆、全局/项目 skill 和全局/项目知识库，卡片可折叠、长内容可展开，并可删除单条记忆字段、memory 管理的 skill 或知识条目；分支 / worktree 标签页只列本插件创建的 Worktree 和 `sl-*` 工作分支，可按项目筛选，可单独删除 Worktree、删除分支，或一次删除 Worktree 和分支。任务标签页和分支 / worktree 标签页都有「一键删除」：任务标签页按当前状态筛选和当前所选项目（未选择项目时为全部项目）删除任务记录（选「全部」时删范围内全部任务，选其他状态时只删该状态的任务），分支 / worktree 标签页删除当前所选项目的全部 Worktree 和分支；被 Host 拒绝的行保留并显示错误，两个动作都保留确认弹窗。任务标签页还可以停止运行中或排队中的 Task，也可以勾选多条记录后一次删除。四个标签页各自加载，任务列表在自己的滚动区内滚动，不把整页撑长。它建立在 [001 领域模型](001-domain.md) 到 [004 配置与提示词](004-config-prompts.md) 之上。

## 三个问题

任务标签页回答两个问题：

1. 现在有哪些 Task，各属于六个面板状态中的哪一个？
2. 哪个 Task 正在等人操作 —— 审查、合并或发送 PR，卡在哪里？

## 一套状态

任务列表是唯一的状态分类来源。六个面板状态是**未合并**、**运行中**、**未审查**、**已完成**、**失败**、**仅回答**。它们互斥、覆盖全部 Task，并按这个顺序作为筛选项和分组标题出现。另有一个「排队中」筛选项，用来单独筛出等待并发名额的 Task；它不是第七个状态，排队中的 Task 仍属于运行中，也计入运行中的计数和分组。面板状态不是 Task 存储值，而是由 [003 生命周期](003-lifecycle.md) 从存储状态、worker 分支、审查记录和 Pull request 事实推导出来的（`src/status.js:8-57`）。Git 项目的 change 任务在 review 通过、worker 向 Router 报告时就落为 `awaiting-merge`，面板立刻显示「未合并」；同一回合随后的 memory 收尾不再改变这个显示，也不会把行拉回「运行中」。停止后的 Task 存储为 `cancelled`，仍归入「失败」分组，但行内带中性的「已取消」标签，和真正的 worker/交付失败区分。每行的「删除任务」先停止运行中或排队中的 Task、确认 worker 已停，再移除任务记录和 worker 会话映射；合并或发布中的 Task 禁用该按钮。勾选多行后也可以一次删除所选任务；列表顶部的「一键删除」删除当前状态筛选和当前所选项目（未选择项目时为全部项目）里的任务记录：选「全部」时是全部任务，选未合并等其他状态时只有该状态的任务；合并或发布中的 Task 由 Host 拒绝并保留；两种删除都保留 worker 分支和工作树。

| 状态 | 出现的条件 | 行内动作 |
| --- | --- | --- |
| 未合并 | Worker 已向 Router 报告，当前 worker HEAD 已审查通过且尚未合并；随后的 memory 收尾不影响 | 合并、提交 PR、删除分支；worker 仍在收尾时可停止或先停止再删除任务 |
| 运行中 | Worker 还没在报告里交付 reviewed HEAD、排队中的 Worker 或交付动作正在进行；报告后的 memory 收尾不算运行中，排队中的 Task 带「排队中」标签，记录失联时带「未确认」标签 | 会话链接；停止；删除任务；worker 分支还在时「删除分支」禁用 |
| 未审查 | Worker 提交了 HEAD，但没有通过的审查；非 Git 任务结束但工作区审查未通过 | 审查（仅 Git 任务）、删除分支（仅 Git 任务） |
| 已完成 | 已审查的 HEAD 已合并，Worker 结束时没有可交付的提交，非 Git 任务审查通过，或非失败 Task 的 worker 分支已被删除 | worker 分支还在时「删除分支」 |
| 失败 | Worker 回合、交付动作或 Task 失败；带「已取消」标签的行是用户停止 | 会话链接；显示保存的失败原因（仅当前失败时，失败后经 `continue_worker` 继续并完成的任务不再显示）；worker 分支还在时「删除分支」 |
| 仅回答 | report 任务交回了报告；同一任务被追加 follow-up、再次交付前显示「运行中」 | 会话链接 |

非 Git 任务没有分支、Worktree、提交和 `git` 字段视图，因此没有合并、提交 PR、审查、删除分支这些 Git 动作；审查通过后行状态直接是「已完成」。面板读取时依旧从任务记录和审查事实推导状态，不新增第七个状态。

面板读取 Task 时只在显示层推导过期的 `review-required`、`delivery-blocked` 或 `failed`：当前 HEAD 已审查时显示为 `awaiting-merge`，也会采纳同一 Project 的另一个 Task 为同一 commit 记录的通关审查；这些都不写任务记录。合并或发送 PR 动作开始前才把可交付状态和采纳的审查落盘。

## 区块

面板顶部有「项目任务」「设置」「记忆系统」「分支 / worktree」四个标签页，没有单独的 Git 交付区。每个标签页的区块如下。

| 区块 | 显示什么 |
| --- | --- |
| 标签栏 | 「项目任务」「设置」「记忆系统」「分支 / worktree」四个标签 |
| 头部 | 当前标签页的标题、一行说明、刷新按钮 |
| 任务筛选 | 仅「项目任务」标签页：「全部」加六个状态筛选项和计数，再加「排队中」筛选项和计数；项目下拉框缩小同一批任务。选中「排队中」时列表只保留排队中的 Task，并按「排队中」一个分组显示 |
| 任务列表 | 仅「项目任务」标签页：每个非空状态一个标题和计数，顺序同上；组内是 Task 行，行首复选框用于批量删除，有 worker 分支的行有「删除分支」，运行中、排队中或报告后仍在收尾的行有「停止」；列表上方显示当前筛选与项目范围内的任务总数和「一键删除」（范围随状态筛选和项目筛选变化），选中「排队中」筛选时这些标签和按钮保持不变。列表在自己的滚动区内滚动 |
| 设置 | 仅「设置」标签页：DSH 当前默认模型、worker 模型的服务商/模型/推理强度、并发 worker 上限、存档占用上限档位、当前存档占用、一键清理和底部共用的保存按钮；Dream 区顶部是自动间隔、黑名单/白名单和名单内容三个控件，中间是可滚动的整理日志终端，底部「手动整理项目」打开可多选也可单选的选择界面 |
| 记忆系统 | 仅「记忆系统」标签页：搜索框（带清空按钮）、项目下拉框、全部展开/收起按钮；搜索框下方是记忆字段、Skill 和知识条目三块计数，点任一计数只显示该类型内容，再点一次恢复全部；内容按全局/项目 × 记忆/Skill/知识拆成六张卡片，说明文字和计数在卡片头，卡片头右侧箭头折叠整张卡片，长字段、skill 正文和知识条目默认截断、按需展开；有内容的字段、skill 和条目带行内「删除」，空卡片显示空状态 |
| 分支 / worktree | 仅「分支 / worktree」标签页：只读说明，项目下拉框，当前项目的本插件对象列表，以及带当前项目对象数和「一键删除」的动作行；每行显示分支名、Worktree 路径、所属项目和对应任务标题/ID/状态（没有任务记录时注明） |
| 提示 | 任务标签页显示加载失败、空列表、无结果、动作错误或完成提示；DSH 从只读 `app.asar` 运行时，在任务列表上方显示「桌面版内置运行时只读，任务卡补丁不可用」、说明和诊断用的运行时目录；有勾选时显示「已选择 N」「删除所选」和「清除选择」；一键删除的动作行显示当前筛选与项目范围内的任务或对象总数和动作结果；一键删除任务的弹窗还写明当前筛选和项目范围。设置标签页显示加载失败、校验错误、保存成功提示和一键清理结果（清理条目数与释放体积）。记忆系统标签页显示加载失败、未保存字段、没有可确定项目的提示、空 skill/知识库卡片、搜索或类型筛选无匹配和删除结果；项目卡片只在选定项目时显示。分支 / worktree 标签页显示加载失败、空列表、当前项目对象总数、动作错误和删除结果 |
| 弹窗 | 合并、提交 PR、删除分支、删除 worktree、删除 worktree 和分支、删除任务、批量删除、一键删除任务、一键删除分支或删除记忆内容的窗口，一次只开一个 |

加载中、空列表和筛选无结果各有独立文字。刷新按钮中止进行中的加载、清空任务和设置标签页的旧提示与勾选，并重新加载任务和设置；记忆系统标签页和分支 / worktree 标签页在选中时读取，在对应标签页刷新会重新读取。面板不做常规自动刷新；任务列表里还有「排队中」的任务时，面板每 3 秒静默轮询任务列表（不进入加载态），名额释放后该行就地转为运行中，选择的筛选保持不变（`client.js:658`、`client.js:835-868`）。记忆系统标签页的搜索和类型筛选只过滤已加载内容，不发请求、不进入加载态；卡片折叠、全部展开/收起和清空搜索也只改本地状态。

## 单条记录怎么读

| 部分 | 行为 |
| --- | --- |
| 选择 | Task 标题前的复选框；正在合并或发布的 Task 不可勾选（`client.js:1526-1535`） |
| 状态 | 六个状态之一，带状态点或 spinner；「未确认」是运行中 Task 的警告标签，「排队中」表示正在等待并发名额，「已取消」表示用户停止，三者都不是第七个状态。失联的 `starting`、`running` 或 `resuming` 超过 2 分钟没有 Worker Session 时，插件启动扫描和派发、Task 结束、停止任务、Worker 释放名额或保存设置触发的队列检查会读 Review、分支和 Worktree HEAD 后把它回收为「未合并」或失败；之后的读取显示回收后的状态而不是一直「未确认」；`ownerPid` 属于其他仍存活插件进程的记录不回收、不启动也不占本进程名额，DSH 未重启时其他对话不会被误改（`client.js:961-966`、`client.js:1541-1545`、`src/launch-queue.js:54-134`、`index.js:520-521`） |
| 标题 | 标题；没有标题时显示 Task ID |
| 项目 | 项目根，即任务行显示和项目筛选所用的绝对路径 |
| 更新时间 | 存储的 `updatedAt`，缺失时用 `createdAt`，按本地时间；只读刷新不会改写它，列表排序因此保持稳定 |
| 失败原因 | 仅映射为失败状态的 Task 上显示保存的失败文本；失败后继续执行到运行中、未审查、未合并、已完成或仅回答时隐藏，成功继续完成时清除存储的旧原因 |
| ID | 16 位 Task ID |
| Router 会话 | 按 Session ID 打开 |
| Worker 会话 | 用父、子 Session ID 打开（`client.js:1548-1549`） |
| Pull request | 在新标签打开；只渲染 `https://github.com/<owner>/<repo>/pull/<number>` 形式（`client.js:525-534`） |

会话按钮打不开时显示打开失败提示。没有 Worker Session 的 Task 不显示 Worker 按钮；面板没有会话打开能力时，标签显示为文本。

## 行内动作

按钮前置条件不满足时禁用，原因放在 `title` 提示里。动作执行期间行内显示「处理中…」，按钮保持禁用。合并和删除分支成功后关闭弹窗，并用 Host 返回的最新任务视图就地更新该行，不重新加载列表、不离开面板；停止成功后用 Host 返回的 `cancelled` 状态就地更新该行；分支 / worktree 标签页的逐行删除成功后就地更新该行；删除任务成功后关闭弹窗并就地移除该行；一键删除对成功的行就地移除、失败的行保留并显示 Host 错误，不重新加载；其他动作成功时关闭弹窗并重新加载列表。成功都显示 Host 返回的消息；失败时显示 Host 的错误文本，没有消息时显示「操作失败。」（`client.js:1372-1521`、`client.js:1098-1179`、`client.js:1214-1248`、`client.js:2308-2372`）。

### 合并

打开弹窗，列出项目 checkout 的本地分支（排除 worker 分支），预选 Task 的 base branch。确认后发送选中的目标分支。合并是本地 `git merge --no-ff --log`，合并提交写明 worker 分支与任务标题，并记录分支上的功能性 commit 摘要；不需要 `gh` 账号，完成后 checkout 回到原来的分支。Host 在响应里返回合并后的任务视图，面板据此就地把该行改为已完成（`client.js:1454-1632`、`src/merge.js:74-153`、`src/git-actions.js:504-528`）。这是用户直接合并入口，不经过 merge worker；用户直接指示的合并、回退或 PR 由 router 派发 `mode=merge`（已有运行中的 merge worker 时追加给它），merge worker 记录意图后由插件在审查通过时合并该 worker 的 reviewed merge branch（回退以 revert 提交的形式包含在其中），或按用户指定的仓库逐个分支推送并打开 PR。面板本身没有回退入口：回退由 Router 派发 `mode=merge` 的 worker 完成。

按钮要求当前 HEAD 审查通过、尚未合并、存储状态属于可交付或可修复集合、项目 checkout 干净且检出在分支上；做不到时按钮直接禁用并在 `title` 写明原因，不会出现按钮可点但动作 409。目标冲突、checkout 脏、HEAD 移动或任务已离开可交付状态都会带原因拒绝（`src/git-actions.js:393-408`、`src/delivery.js:38-53`）。

### 提交 PR

打开弹窗，先检查 GitHub 账号。没有登录的 `gh` 时显示「需要 gh 账号：」和 `gh` 错误，不能提交。有账号时列出 checkout 的 remote 及其对应的 GitHub 仓库，由用户选择仓库。确认后把 reviewed HEAD 推到该 remote，并创建或复用 Pull request（`client.js:1372-1521`、`client.js:1597-1599`、`client.js:1623-1626`、`src/git-actions.js:530-584`）。发送 PR 与合并共用状态、审查和 HEAD 前置校验，唯一额外条件是 GitHub 账号和 remote；Host 在执行前会再验证 `gh auth status`（`src/delivery.js:38-53`、`src/git-actions.js:530-542`）。

当前 HEAD 未审查、项目没有 GitHub remote、Task 已合并或 PR 已关闭时按钮禁用。已有同一 HEAD 的 Pull request 时直接复用，不重复创建。

### 审查

从对应的 Worker Session 对已提交的 HEAD 启动一次独立审查，并记录裁决。Reviewer 用 `submit_review` 填内容，内容为「通过」就是通过，其他内容记为审查意见。按钮要求 HEAD 未审查、有提交、Worker Session 仍活着；没有会话时禁用并给出原因（`client.js:1565-1568`、`client.js:1246-1259`、`src/git-actions.js:410-414`）。

### 删除分支

凡是任务记录里还有 worker 分支的行都显示「删除分支」，不要求分支已合并：已合并、已发布 PR 和未合并的分支都可以删除。任务处于运行中（`queued`、`starting`、`running`、`resuming`、`publishing`、`merging`）时按钮禁用，原因放在 `title`。打开确认弹窗显示分支名；未合并的分支额外提示删除会丢弃分支及其工作树且不可恢复；确认弹窗只读任务行里的分支信息，不读取分支历史。确认后 Host 拒绝仍在运行的任务、有未提交改动的工作树（`./tmp` 和 `./out` 下未跟踪临时/产物文件除外）、工作树移除失败以及仍被其他工作树检出的分支，并返回明确错误；其余情况先移除该 Task 的干净 Worktree，再删除分支，记录 `branchDeletedAt` 并清空 `worktree`。删除后未失败的 Task 按已完成显示，失败 Task 保持失败；Host 返回该行最新视图，面板就地更新并隐藏按钮，不重新加载列表（`client.js:1372-1521`、`client.js:1569-1573`、`client.js:1445-1453`、`src/git-actions.js:349-355`、`src/git-actions.js:415-416`、`src/git-actions.js:586-605`、`src/merge.js:165-214`）。

### 分支 / worktree

标签页只列本插件创建的 Worktree 和 `sl-*` 工作分支，沿用任务已有状态推导：分支 tip 已合入对应任务的 base branch 时显示「已完成」，即使任务记录仍是 `awaiting-merge`，读取不写回记录；用户自己的分支、其他 Worktree 和 master 不出现。项目下拉框的项目根来自任务记录和项目登记（删除任务前的记录），项目的任务记录删光后仍然保留，孤儿对象照常列出。每行显示分支名、Worktree 路径、对应任务与状态。有 Worktree 的行提供「删除 worktree」（只移除检出、保留分支）和「删除 worktree 和分支」（一步删除，等价于任务页的「删除分支」）：这一步删除在同一个按项目根串行的上下文里先移除干净 Worktree、再执行 `git branch -D`（仍被其他 Worktree 检出的分支由 git 拒绝并报告持有者），并清空 `worktree`、记录 `branchDeletedAt`；没有任务记录的孤儿对象同样可删。删除分支按钮只在没有 Worktree 的行出现。各动作都有确认弹窗并写明会删除什么、哪部分不可恢复，一步删除还会说明未合并的提交会丢失；成功后只就地更新该行，不刷新页面、不重新加载列表。任务仍在运行时三个按钮都禁用并给出原因，服务端也会拒绝；Worktree 有未提交改动时用既有措辞拒绝且绝不 `--force`（`./tmp` 和 `./out` 下未跟踪临时/产物文件不算脏，移除前清掉）；Worktree 已删但分支删除失败时返回明确错误并说明残留的分支（`client.js:2267-2372`、`src/branches-panel.js:15-72`、`src/git-actions.js:679-825`、`src/merge.js:219-290`）。

### 停止任务

运行中、排队中、以及已经向 Router 报告但 worker 仍在跑 memory 收尾的 Task 行显示「停止」，其他状态没有这个按钮。点击后不打开确认弹窗，直接向 `/superagent-lite/tasks` 发送 `POST`，body 为 `{"taskId":"<id>","action":"stop"}`；成功后该行保留在列表里，状态按 Host 返回的 `cancelled` 就地更新为「失败」分组并加上「已取消」标签，显示「任务已停止；worker 已中断，并发名额已释放。」，不刷新页面、不重新加载列表；在「排队中」筛选下操作后该行离开排队列表，筛选显示空状态。服务端只接受 owner，在 Task 锁内把 `queued`、`starting`、`running` 或 `resuming`（或 worker 仍活着的 `awaiting-merge`）写成 `cancelled`，调用 `ctx.subagents.interrupt` 中断 Worker 当前执行，并立即触发启动队列；已经取消的 Task 重复停止返回 200，不会报错。Router 直接说停止时走 `stop_worker`，与面板共用同一停止路径。停止不删除记录、Session 映射、worker 分支或 Worktree，也不会恢复已停止的 Task（`client.js:1181-1213`、`client.js:1554-1558`、`src/board.js:23-71`、`src/task-store.js:127-149`、`src/worker-stop.js`、`src/worker-control.js:5-20`）。

「已取消」是明确的用户停止终态，不是 worker 回合失败：停止写入 `cancelled` 和 `cancelledAt`，清空失败原因，也不会自动恢复；worker 失败（`failed`）和交付阻塞（`delivery-blocked`、`merge-conflict`）由回合或交付事件写入并保留失败原因。失败后经 `continue_worker` 继续执行并完成的任务清除旧失败原因，面板读取时也只对当前为失败状态的行返回失败原因，因此已显示「已完成」「未合并」等状态的行不会带出旧失败。

### 删除任务

每行都显示「删除任务」。正在合并或发布（存储状态 `merging` 或 `publishing`）时按钮禁用，原因放在 `title`。点击后打开确认弹窗；任务仍运行或排队时，弹窗说明会先停止 worker，确认后发送 `DELETE /superagent-lite/tasks?taskId=<id>`。Host 先在 Task 锁内停止任务并中断 worker，再等待 worker 离开运行态；等待超过 10 秒返回 `409` 并保留记录。确认已停后移除任务记录和 worker 会话映射，不删除 worker 分支或 Worktree；删除前把项目根写进 `~/.dsh/superagent-lite/projects.json`，所以删光某个项目的任务后，分支标签页仍能看到该项目的 Worktree 和 `sl-*` 分支。面板关闭弹窗并就地移除该行（`client.js:1372-1521`、`client.js:1596-1600`、`src/board.js:72-128`、`src/worker-control.js:22-42`、`src/task-store.js:108-124`）。

合并或发布正在执行（存储状态为 `merging` 或 `publishing`）时，服务端拒绝删除；空 ID 或未知 ID 分别返回 400 和 404。

### 批量删除

每条 Task 前都有复选框。勾选后列表上方出现「已选择 N」「删除所选」和「清除选择」；点「删除所选」打开一次确认弹窗，确认后逐条调用 `DELETE /superagent-lite/tasks?taskId=<id>`。正在合并或发布的 Task 复选框禁用，不能进入批量选择；运行中、排队中或报告后仍在收尾的 Task 可以勾选，删除时会先停止再删除（`client.js:651-654`、`client.js:949-958`、`client.js:1660-1695`）。

成功的记录立即从列表移除并显示完成提示；部分失败时确认弹窗保留，展示 Host 返回的错误，成功的记录已经移除，失败项保持勾选，关闭弹窗后错误也显示在列表上方。批量删除任务不删除 worker 分支或 Worktree。运行中、排队中或报告后仍在收尾的 Task 也可以在行内用「停止」立即中断并保留记录。

### 一键删除

两个标签页各有一个「一键删除」入口，用来把当前范围内的内容一次全部删掉，不需要逐个勾选或逐行点击：任务标签页只处理当前状态筛选和当前所选项目（未选择项目时为全部项目）里的任务，选「全部」时删除范围内全部任务，选未合并等其他状态时只删该状态的任务；分支 / worktree 标签页只处理当前所选项目。

| 项 | 行为 |
| --- | --- |
| 任务标签页 | 动作行显示当前状态筛选和当前所选项目（未选择项目时为全部项目）范围内的任务数与「一键删除」。确认弹窗写明当前筛选、项目范围和条数，说明会删除这个范围内的全部任务（选未合并时只有未合并的任务）；确认后按列表顺序逐条调用 `DELETE /superagent-lite/tasks?taskId=<id>`，运行中或排队中的 Task 先停止再删除，合并或发布中的 Task 也进入目标，被 Host 拒绝后保留。成功的行立即移除，失败的行保留并显示 Host 错误；worker 分支和工作树不删除，项目根在逐条删除前写入项目登记，所以分支标签页不会因为项目任务被删光而丢失该项目的对象。删除所选项目的最后一个任务后，项目筛选回退到「全部项目」。 |
| 分支 / worktree 标签页 | 项目下拉框和对象列表上方显示当前项目的对象数和「一键删除」，其他项目的对象不在目标里。目标是有 Worktree 的行走 `kind=worktree-and-branch`，没有 Worktree 的行走 `kind=branch`；任务仍在运行的行也进入目标，被 Host 拒绝后保留，确认弹窗显示对象总数和所属项目。确认后在同一套按项目根串行的端点上逐条删除；成功行立即移除，失败行保留并显示 Host 错误。带 Worktree 的行会同时丢弃未合并的提交，且无法恢复。删除分支或 Worktree 只结算对应任务，不删除任务记录，也不影响任务标签页里的项目。 |
| 确认与就地更新 | 两个入口都先打开确认弹窗，说明删除范围（任务标签页含当前筛选与项目）、Host 会拒绝的行和不可恢复性。执行期间按钮和确认按钮保持禁用；全部成功后关闭弹窗并显示完成提示，部分失败时弹窗保留并展示聚合后的错误。不刷新页面、不重新加载列表（`client.js:1098-1179`、`client.js:1214-1248`、`client.js:1633-1658`、`client.js:1685-1695`、`client.js:2308-2372`）。 |

## 分支 / worktree

「分支 / worktree」标签页把本插件创建的隔离对象单独列出来，回答「哪些 Worktree 和 `sl-*` 分支还在、分别属于哪个任务、能不能安全清掉」。它按项目下拉框一次只显示一个项目，不重新分类任务，也不读取用户自己的 Git 分支。

| 项 | 行为 |
| --- | --- |
| 只列本插件对象 | 对象来自任务记录和项目登记（`~/.dsh/superagent-lite/projects.json`）里的 Git 项目根：删除任务记录前把项目根写进登记，因此项目的任务记录删光后仍然列出。只取 `<项目根>/.agents/worktrees/` 下的 Worktree（且分支名以 `sl-` 开头）和本地 `refs/heads/` 中的 `sl-*` 工作分支；你自己的分支、其他 Worktree 和 master 不进入清单，也无法通过该端点删除。删除任务、删除分支和删除 Worktree 三个方向互相独立：删除项目（全部任务记录）不隐藏也不删除分支对象；删除分支或 Worktree 只结算对应任务，不删除任务记录、不删除项目，也不影响任务标签页（`src/git-actions.js:679-825`、`src/project-store.js`） |
| 项目筛选 | 标签页顶部按项目根列出下拉框，默认显示最近任务所属的项目，一次只显示一个项目的对象；切换项目只改当前列表，不重新读取、不刷新页面 |
| 每行内容 | 分支名、Worktree 路径（没有时显示「无 worktree」）、项目根、对应任务标题和 16 位 ID，以及任务在六个面板状态中的状态（分支 tip 已合入该任务的 base branch 时显示「已完成」，即使记录仍是 `awaiting-merge`；找不到任务记录时显示「无任务记录」）（`client.js:2267-2307`、`src/git-actions.js:687-753`） |
| 删除 worktree | 只移除该 Worktree 的检出，保留 `sl-*` 分支；确认弹窗写明 Worktree 路径和不可恢复。删除后该行保留，路径变为「无 worktree」，「删除分支」随之可用。有未提交改动或移除失败的 Worktree 会被拒绝（`./tmp` 和 `./out` 下未跟踪临时/产物文件不算脏，移除前清掉；`src/merge.js:219-233`） |
| 删除 worktree 和分支 | 带 Worktree 的行可以一步删除检出和分支，等价于任务页的「删除分支」。Host 在同一个按项目根串行的上下文里先移除干净 Worktree，再执行 `git branch -D`（仍被其他 Worktree 检出的分支由 git 拒绝并报告持有者），并清空对应任务记录的 `worktree`、记录 `branchDeletedAt`；只结算这一条任务，不删除任务记录、不删除项目，也不影响其他任务。没有任务记录的孤儿对象同样可删。确认弹窗写明会同时删除检出与分支、未合并的提交会丢失且无法恢复。Worktree 有未提交改动时用既有措辞拒绝且不 `--force`（`./tmp` 和 `./out` 下未跟踪临时/产物文件不算脏，移除前清掉）；Worktree 已删除但分支删除失败时返回错误，说明分支仍在的残留状态（`src/merge.js:241-271`、`src/git-actions.js:803-823`） |
| 删除分支 | 只在没有 Worktree 的行显示（分支被任何 Worktree 检出时不可用）；确认弹窗写明分支名和不可恢复。删除成功后该行移除，对应任务记录清空 `worktree` 并记录 `branchDeletedAt`，任务标签页把非失败任务显示为已完成；任务记录本身和项目都保留（`src/merge.js:274-291`、`src/git-actions.js:784-801`） |
| 运行中的任务 | 任务处于 `queued`、`starting`、`running`、`resuming`、`publishing`、`merging` 时，「删除 worktree」「删除 worktree 和分支」「删除分支」都禁用并给出原因；服务端也会按 Task 状态拒绝。一键删除也会尝试这些行，但 Host 拒绝后保留其 Worktree 和分支（`src/git-actions.js:687-753`、`src/merge.js:219-275`） |
| 一键删除 | 列表上方的动作行显示当前所选项目的对象数。确认后只逐条删除当前项目的对象：有 Worktree 的行用一步删除，没有 Worktree 的行只删分支；运行中的行也在目标里，但被 Host 拒绝后保留，失败的行保留并显示错误。全部成功后就地移除成功行，不重新加载列表（`client.js:2308-2372`） |
| 就地更新 | 三个逐行删除动作和一键删除成功后不刷新页面、不重新加载列表：删除 Worktree 用 Host 返回的最新行替换当前行，删除分支和一步删除直接移除当前行，一键删除移除所有成功的行；成功提示用 Host 返回的消息或完成提示，失败时错误同时显示在标签页和确认弹窗里（`client.js:1098-1179`） |
| 权限 | 端点 `/superagent-lite/branches` 只允许安装 owner；GET 返回对象清单，DELETE 用 `kind=worktree`（`projectRoot`、`branch`、绝对 `path`）只删 Worktree，用 `kind=worktree-and-branch`（同样带绝对 `path`）删 Worktree 和分支，或用 `kind=branch`（`projectRoot`、`branch`）删分支。未知 kind、相对项目根、非 `sl-*` 分支或删除 Worktree 时缺绝对路径返回 400；拒绝删除或 Git 读取失败返回 409（`src/branches-panel.js:15-72`） |

## 设置

面板的「设置」标签页用底部同一个「保存」按钮保存 worker 默认值、存档上限和 Dream 设置。

「设置」标签页读取并保存 `~/.dsh/superagent-lite/worker-settings.json` 和记忆整理设置 `~/.dsh/superagent-lite/memory-consolidation.json`，只允许安装 owner 操作。加载时显示 DSH 当前默认模型、当前存档体积和条目数；模型目录不可用时仍允许填写已知的服务商和模型。

| 项 | 行为 |
| --- | --- |
| Worker 模型 | 服务商、模型和可选的推理强度三个输入框，带模型目录建议；三项都留空时保存 `null`，新 worker 跟随 DSH 默认模型（`src/settings-panel.js`、`src/worker-settings.js`） |
| 并发 worker 上限 | 1–16，默认 3；超出的新 Task 显示「排队中」，有空闲名额后按创建顺序启动；review 和 Dream 都不占 worker 名额（Dream 是 Router helper，不创建 Task），但它们和 worker 一起计入 DSH Host 的 `maxActiveSubagents`（官方默认 8）；Host 报 `ACTIVATION_LIMIT_REACHED` 时任务保持「排队中」等下一次队列检查，不显示失败；失联的 `starting`、`running` 或 `resuming` 超过 2 分钟会在启动和下一次队列检查中按交付事实回收为「未合并」或失败，失联的 `starting`/`resuming` 不再占名额；其他仍存活插件进程拥有的记录不回收、不启动也不占名额（`src/launch-queue.js:54-134`、`src/launch-queue.js:250-273`、`src/subagent-capacity.js`） |
| 存档占用上限 | 固定档位单选 10M、100M、500M、1G、5G、10G 或无限制，默认 1G；其他值返回 400。保存时和每次 Worker 回合写入归档后，服务端按 `task/archive/` 的磁盘占用从最旧存档开始清理，直到不超过上限；运行中或未完成任务相关的存档保留。选「无限制」不做自动清理（`src/worker-settings.js`、`src/settings-panel.js`、`src/archive-cleanup.js`、`src/memory-store.js`、`src/memory.js`） |
| 一键清理 | 立即删除已完成、已取消任务和没有任务记录的存档，保留运行中或未完成任务相关的存档；结果统计清理的条目数和释放体积。与保存设置共用 owner-only 端点，发送 `POST {"action":"clean"}`（`client.js:1322-1351`、`client.js:1772-1796`、`src/settings-panel.js`、`src/archive-cleanup.js`、`src/memory-store.js`） |
| 保存 | 设置页底部只有一个「保存」按钮：先保存 worker 模型、并发上限和存档上限，再在 Dream 设置有改动时写全局间隔、模式和名单；只影响之后启动的 worker 的模型选择，已有 worker 保持原模型。存档上限保存后立即生效并可能当场清理超限存档；Dream 设置保存不触发整理。Dream 运行中共享保存按钮禁用；失败原因显示在保存按钮上方（`client.js:1260-1321`、`client.js:1352-1424`、`src/settings-panel.js`、`src/memory-consolidator-panel.js`） |
| Dream | 顶部三个并排控件：第一个是全局自动整理间隔（仅手动，或每 1/3/7/14/30 天），第二个是黑名单/白名单，第三个「名单内容」打开二级选择界面勾选项目；中间是等宽字体、固定高度、可滚动的整理日志终端；底部「手动整理项目」打开同样的项目选择界面，可勾选一个或多个项目后点「立即整理」。自动间隔、模式和名单的改动都由设置页底部共用的「保存」按钮落盘；Dream 运行中共享保存和手动整理禁用，面板每 3 秒轮询 `running` 列表和日志直到完成。日志行显示开始/完成/失败、触发方式和项目，完成行另显示候选/更新/删除/跳过（`src/memory-consolidator-panel.js`、`src/memory-consolidator.js`、`client.js:1799-1956`） |
| 权限 | `/superagent-lite/worker-settings` 的 GET 和 POST 都只允许安装 owner；非 owner 返回 401/403（`src/settings-panel.js`）。`/superagent-lite/memory-consolidator` 的 GET 和 POST 同样只允许 owner；GET 可带绝对 `projectRoot`，POST 接受 `{mode, autoIntervalDays, projects:[{projectRoot, listed}]}` 或 `{"action":"run","projectRoot":"…"}`，模式、项目根、间隔或名单非法返回 400、没有 live Router 409（`src/memory-consolidator-panel.js`） |

bundle 组成和提示词文字仍在 `cordis.patch.yml` 与 [004 配置与提示词](004-config-prompts.md) 列出的源文件里；设置页不编辑提示词。记忆没有写入或编辑入口：全局/项目记忆、memory 管理的 skill 和全局/项目知识库由 memory 角色和 Dream 维护，记忆系统标签页只能逐条删除；所有角色（包括 Router 和不使用本插件的预设）通过应用级 `knowledge_query` / `knowledge_get` 读取当前项目的全局 + 项目知识。

## 记忆系统

「记忆系统」标签页展示记忆、memory 管理的 skill 和全局/项目知识库，并允许安装 owner 删除单条内容；写入由 memory 角色在 change 任务收尾时完成，并由 Dream 跨任务合并、纠正和清理。聊天里 memory 的触发请求仍显示为「收到任务消息」卡片，但正文只有会话记录路径、任务/角色/分支等元信息和读取指引，不内联对话正文（`docs/HOST-PATCH.md`、`src/memory.js`）。

| 项 | 行为 |
| --- | --- |
| 概览 | 搜索框下方是三块计数：已保存/全部记忆字段、Skill 数、知识条目数。点任一块只显示该类型卡片，再点一次恢复全部；计数随搜索关键词一起变化，只读已加载数据，不发请求（`client.js:2066-2237`） |
| 搜索 | 标签页顶部的搜索框按关键词本地过滤已加载内容：全局/项目记忆字段、skill 的名字/description/正文、全局/项目知识条目文本和编号；匹配不区分大小写，只更新当前标签页，不发请求、不清空数据、不刷新页面；有内容时显示清空按钮，清空后恢复全部内容；无匹配时显示「没有匹配关键词的记忆内容。」 |
| 项目 | 下拉框列出任务记录里的项目根，默认选中最近更新的任务所属项目；项目卡片和项目知识库跟随该选择重新读取；没有任务可确定项目时只显示全局记忆、全局 skill 和全局知识库并给出提示 |
| 卡片 | 全局记忆、项目记忆、全局 skill、项目 skill、全局知识库和项目知识库各是一张卡片，按宽度自适应排成一列或两列。卡片头有图标、标题、说明、计数和折叠按钮；折叠后只保留卡片头，标题和计数仍可见。空的 skill 卡片和知识库卡片显示空状态而不是整块消失（`client.js:2042-2063`） |
| 全局记忆 | 用户画像（`userProfile`）；未保存的字段显示「未保存」；有内容时行内「删除」；超过约 3 行的长文本默认截断，按「展开」看全文 |
| 项目记忆 | 责任（`responsibilities`）和定位（`positioning`），按项目根隔离；有内容时行内「删除」；长文本与全局记忆一样默认截断、按需展开 |
| 全局/项目 skill | 按名字列出由 memory 管理的 skill（frontmatter 带 `author: memory`，旧固定名字在迁移前也显示），默认折叠为名字和 description 摘要，点摘要才展开完整正文；每个 skill 有「删除」按钮，确认后调用 `DELETE /superagent-lite/memory?kind=skill&scope=…&name=…`（项目 skill 再带 `projectRoot`），只移除该 skill 的目录和 `SKILL.md`，就地更新当前标签页，不重新加载列表、不刷新页面 |
| 知识库 | 分「全局知识库」和「项目知识库」两张卡片：全局不随项目切换，项目跟随下拉框；都按条目显示编号、文本和更新时间，带条目计数；没有条目时显示空状态，长条目默认截断、按需展开。内容在标签页自己的滚动区内滚动；有内容时行内「删除」 |
| 展开 | 字段行、知识条目行和 skill 摘要行都能单独展开/收起；工具栏的「全部展开 / 全部收起」一次切换当前可见的全部长字段、skill 正文和知识条目 |
| 删除 | 行内「删除」打开确认弹窗，写明要删除的字段、skill 或条目；确认后发送 `DELETE /superagent-lite/memory`，知识条目带 `scope=global|project`（项目再带 `projectRoot`），成功后只更新当前标签页里的数据、显示完成提示，不重新加载标签页、不刷新页面 |
| 刷新 | 标签页选中时读取；在该标签页刷新重新读取，切换项目立即重新读取，不刷新页面、不离开面板。刷新会重置类型筛选、卡片折叠和展开状态，但保留搜索关键词 |
| 权限 | 只有安装 owner 能读取和删除；端点 `/superagent-lite/memory` 接受 GET 和 DELETE，非 owner 返回 403；DELETE 支持 `kind=memory`/`skill`/`knowledge`：未知 kind/scope/field、skill 缺 `name`、知识缺 `id` 或 `scope`、非法项目根或项目作用域缺绝对 `projectRoot` 返回 400；存储读取或删除失败返回 409 |

排版沿用 DSH Web 设置页的 `--dsw-alias-settings-card-stroke` / `--dsw-alias-settings-card-fill` 卡片底色和 `--dsw-alias-label-*` 文字层级，但把原来一列四段的堆叠改成按内容类型分卡的响应式网格：搜索行保留放大镜图标和项目选择，下面用三块可点击计数做概览和类型筛选，卡片头用图标、标题、计数和折叠按钮建立层级，长文本和条目的展开/收起仍用带 chevron 和 `aria-expanded` 的按钮；删除动作保持在行尾但降为轻量文字按钮。窄面板下网格变为一列、隐藏概览图标，其余层级不变。

记忆和知识读取自 `~/.dsh/superagent-lite/memory/`：全局记忆、项目记忆、全局知识库和按项目根哈希分文件的 `knowledge/` 项目知识库；skill 读取自全局 skill 根和 `<项目根>/.dsh/skills/<skill名>/SKILL.md`（`src/memory-store.js`）。删除记忆字段会清空该字段；删除 skill 会移除该 skill 的目录和 `SKILL.md`，不动其他 skill；删除知识条目会从对应的全局或项目知识库文件移除，之后的 `knowledge_query` 不再返回它。删除全局记忆后 Router 注入的全局记忆缓存随之刷新。面板不新增或编辑这些文件。

## 设计原则

1. **一套状态系统。** 六个任务状态负责分类；「分支 / worktree」标签页只列本插件对象并沿用这些状态，不新增第七个状态或第二套分类，任务行的 Git 动作仍属于任务行及其弹窗（`src/status.js:8`）。
2. **只回答该问的问题。** 任务标签页回答任务状态和下一步动作，分支 / worktree 标签页回答哪些本插件对象还在、能否清掉；不为凑视图增加无关信息。
3. **监督而不是静默交付。** 每次刷新只发只读 GET，过期的任务状态和匹配的审查记录都只在显示层推导，不写任务记录、也不刷新 `updatedAt`；合并或发送 PR 动作开始前才把可交付状态落盘。任务行的动作标记（可停止、可删除、已取消、排队中、未确认）沿用存储生命周期，因为停止和删除接口按同一条存储记录复核。读取不碰项目文件；合并、发送 PR、删除分支、删除 Worktree、一步删除 Worktree 和分支、停止任务、删除任务、一键删除任务、一键删除分支和删除记忆内容只在用户明确确认的动作里写（`src/board.js:16-167`、`src/git-actions.js:330-454`、`src/git-actions.js:586-605`、`src/memory-panel.js`、`src/branches-panel.js:15-72`）。
4. **一行一个动作并给出原因。** 按钮禁用时说明缺什么，用户不必翻文档才知道为什么。
5. **诚实状态。** Worker Session 不在时显示「未确认」；已合并显示「已完成」；已审查未合并显示「未合并」——Git 的 change 任务在向 Router 报告时就进入，随后同一回合的 memory 收尾不再改变它；缺审查显示「未审查」。
6. **链接而不复制。** 会话在对应 Session 里，审查在 GitHub 上，面板只给链接。
7. **安全目标。** 只跟随同源面板请求和 GitHub PR URL，其他协议不渲染（`client.js:525-534`）。
8. **显式刷新，排队例外。** 面板在打开和点击刷新时加载，不做常规轮询；只有列表里还有「排队中」的 Task 时，才静默轮询任务列表，让名额释放后的行就地转为运行中。
9. **仅 owner。** 不是安装 owner 的请求拿不到任务数据、分支 / Worktree 数据或记忆数据（`src/board.js:16-22`、`src/memory-panel.js`、`src/branches-panel.js:15-26`）。
10. **记忆由 owner 删除。** 记忆系统标签页只读取内容并删除用户明确确认的单条记忆、memory 管理的 skill 或知识；新增和编辑仍只由 memory 角色和 Dream 完成（`src/memory-panel.js`、`src/memory.js`、`src/memory-consolidator.js`）。
