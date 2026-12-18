# 003 生命周期

这份文档跟着一个已受理的 Task 从派发走到结束。它建立在 [001 领域模型](001-domain.md) 和 [002 规则与权限](002-rules.md) 之上。

## 阶段

Task 记录只保存一个生命周期状态；面板不直接显示它，而是用存储状态、worker 分支、审查记录和 Pull request 事实推导出六个面板状态（`src/status.js:20-57`、`src/git-actions.js:330-454`）。推导回答的是「现在这个人能对这个 Task 做什么」。
| 面板状态 | 成立条件（从上往下读） |
| --- | --- |
| `running` / 运行中 | 存储状态是 `queued`、`starting`、`running`、`resuming`、`publishing` 或 `merging` |
| `completed` / 已完成 | 存储状态是 `merged`；或 worker HEAD 是基础分支 tip 的祖先；或 reviewed HEAD 是基础分支 tip 的祖先（worktree 已不在时）；或 reviewed HEAD 的精确 PR 是 `MERGED`；或非失败 Task 的 worker 分支已被删除 |
| `failed` / 失败 | 精确 PR 是 `CLOSED`，或存储状态是 `cancelled`、`interrupted`、`merge-conflict` |
| `unmerged` / 未合并 | 当前 worker HEAD 有通过的审查且尚未合并；同一 Project 的另一个 Task 为同一 commit 记录的审查也算，面板只在显示层采纳，不写回本 Task |
| `completed` / 已完成 | Worker 回合以 `completed` 结束，且分支在基础 commit 之后没有提交，没有可审查的内容 |
| `unreviewed` / 未审查 | worker 分支有提交，且当前 HEAD 没有通过的审查 |
| `failed` / 失败 | 其他失败存储值（`failed`、`delivery-blocked`） |
| `answer` / 仅回答 | Task 是 report 模式且存储为 `completed`，或记录了 `report`（`report_task` 已交付）；report 任务被 follow-up 重新打开（`running`/`resuming`/`starting`/`queued`）时显示运行中，不进入审查和合并判断，其余情况显示运行中或失败 |

存储状态为 `review-required`、`delivery-blocked`、`failed` 或 `ready`，而当前 HEAD 已有通过的审查时，面板把 Task 显示为 `awaiting-merge`；存储为 `review-required` 且 HEAD 已合并时显示为 `merged`。这些只是推导值，读路径不写记录；合并或发送 PR 动作开始前先用 `refreshDeliverable` 把可交付状态落盘，避免动作因存储状态过期而拒绝。面板按钮与动作读同一套可交付/可修复分类：不在这两个集合里的状态直接禁用按钮并给出原因，不会可点后才 409。worktree 已不在时用任务记录的 reviewed HEAD 核对基础分支（`src/git-actions.js:382-388`、`src/git-actions.js:662-677`）。

存储阶段表从上往下读，第一条成立的条件就是记录的生命周期阶段。精确匹配的合并 PR 可以覆盖存储的交付状态，`unconfirmed` 由面板在读取时计算。

change 任务在 worker 向 Router 报告时就把 review 结果落定：报告送达后，review 已通过的 Task 写为 `awaiting-merge`，面板立刻显示「未合并」；同一回合随后还要跑 memory 收尾，但它不再把行拉回「运行中」，也不改变交付状态。subagent/end 补 `stopReason`/`finishedAt`，worker 回合失败时同时写入 `failure` 并通知 Router，HEAD 不再等于 reviewed HEAD 时把它降回 `review-required`（`src/message-router.js:28-36`、`index.js:448-455`、`index.js:471-475`、`src/status.js:20-57`）。

| 阶段 | 成立条件 | 面板状态 |
| --- | --- | --- |
| `unconfirmed` | 存储状态是 `starting`、`running` 或 `resuming`，但没有活着的 Worker agent | `running`，带「未确认」标签 |
| `merged` | 存储状态是 `merged`；或 reviewed HEAD 的精确 PR 是 `MERGED`；或 worktree 已不在时记录的 reviewed HEAD 已包含在基础分支 | `completed` |
| `delivery-blocked` | 存储状态是 `delivery-blocked`，且 HEAD 未通过审查 | `failed` |
| `merging` | 存储状态是 `merging` | `running` |
| `publishing` | 存储状态是 `publishing` | `running` |
| `awaiting-ci` | 存储状态是 `awaiting-ci` | `unmerged` |
| `merge-queued` | 存储状态是 `merge-queued` | `unmerged` |
| `awaiting-merge` | 存储状态是 `awaiting-merge`（change 任务在报告时写入，merge 任务在回合结束时写入） | `unmerged` |
| `review-required` | 存储状态是 `review-required`，或覆盖的 commit 没有通过的审查 | `unreviewed`；分支没有提交时是 `completed` |
| `completed` | 存储状态是 `completed`；report 任务交付了 `report` | report 任务是 `answer`（被 follow-up 重新打开时是 `running`），其余是 `completed` |
| `failed` | 存储状态是 `failed`，且 HEAD 未通过审查 | `failed` |
| `resuming` | 存储状态是 `resuming`，且有活着的 Worker agent | `running` |
| `running` | 存储状态是 `running`，且有活着的 Worker agent | `running` |
| `starting` | 存储状态是 `starting`，且有活着的 Worker agent | `running` |
| `queued` | 存储状态是 `queued`，等待插件 worker 名额或 Host 子代理名额；可停止，停止后是 `cancelled` | `running`，带「排队中」标签 |
| `cancelled` | 存储状态是 `cancelled`，用户从面板停止；worker 已中断，名额已释放 | `failed`，带「已取消」标签 |

存储阶段表以 worker 分支仍存在为默认前提。worker 分支已删除的 Task 不再按分支推导面板状态：非失败的 Task 显示为已完成，失败 Task 保持失败（显示值不写回存储状态）。worktree 已移除但任务记录仍保留分支名时，面板用记录的 reviewed HEAD 判断是否已合入基础分支，不会因为读不到工作树而停在「未合并」；report 任务同样不进入分支推导（`src/git-actions.js:349-355`）。

面板字典还识别 `ready`、`merge-queued`、`merge-conflict`、`interrupted`、`cancelled` 的文案；当前停止路径写入 `cancelled` 终态并保留活动记录，供面板显示「已取消」标签。旧版本排队取消留下的 `cancelled` 墓碑仍可被 `worker_status` 查询，面板列表不显示（`client.js:53-54`、`src/status.js:10-12`、`src/task-store.js`、`src/worker-status.js`）。

## 执行

### Worker Session

派发时先读取项目根与 checkout：Git 项目的未提交改动在创建 Task 前自动 stash（忽略文件和 `.agents/worktrees/` 下的插件工作树保持不动），文件清单随 `dispatch_worker` 的工具结果返回给 Router。`dispatch_worker` 先写 `queued` 记录，再由启动队列在插件 worker 名额内标记为 `starting`，通过 `ctx.subagents.startActivation` 启动一个 Worker Session；DSH Host 的 `maxActiveSubagents`（官方默认 8）是 worker 与 review/memory/Dream 子代理共用的另一层硬上限，Host 报 `ACTIVATION_LIMIT_REACHED` 时 Task 退回 `queued` 等待而不是落 `failed`（`src/dispatch.js:331-465`、`src/launch-queue.js`、`src/subagent-capacity.js`）。启动成功后队列向 Router 注入一条无需动作的状态通知，说明排队任务已开始；Router 也可随时用 `worker_status` 查询任务，用 `branch_status` 查询项目里现有的 worker 分支和 worktree。change、report 和 merge 模式都走同一条启动路径，`remove_worker_branches` 不启动 worker，因此没有这条路径；`mode=merge` 遇到同一 Router Session 和 Project 已有运行中的 merge worker 时，不启动新 Session，而是把合并或回退目标追加到该 Task 并给 worker 发送 follow-up。启动前队列会重读 Task，并在项目根补建缺失的 `./tmp`，report 任务还补建 `./out`；启动成功后，排队期间由 `continue_worker` 记录的要求会按顺序在 dispatch 消息之后送达。如果它在拿到名额后被停止，就不再启动 Worker。激活期间被停止或删除的 Task，启动路径和 `agent/created` 都会中断新 worker，避免停止后仍留下运行中的会话（`src/launch-queue.js:150-252`、`index.js:222-238`）。


| 属性 | 值 |
| --- | --- |
| Session ID | 启动前生成的随机 UUID，写入 Task 并建立 Session 映射 |
| Agent 名 | `sl-<taskId>` |
| 标签 | `<projectRoot>: <title>` |
| 工作目录 | Project 根（非 Git 项目直接在这里修改） |
| 预设 | `superagent-lite-worker` |
| 投递 | `parent`，Router 接收 Worker 报告 |
| 深度 | `ctx.subagents.resolveMaxDepth()` |
| 首条消息 | `buildWorkerPrompt` 生成的任务消息、用户输入里自动转交的文件路径，以及 Task 记录的 `files` / `images` 附件块；排队期间收到的 follow-up 在首条消息之后按顺序送达（`src/launch-queue.js:183-199`、`src/launch-queue.js:213-220`、`src/input-attachments.js:108-205`） |
Host 创建 Worker agent 后，`agent/created` 通过 Session 映射找到 Task，核对父 Session，并把 `starting` 或 `resuming` 改为 `running`（`index.js:228-244`、`src/task-store.js:177-191`）。这个状态更新带条件：如果 Task 已被停止成 `cancelled`，不会写回 `running`，而是直接中断 agent。注册主体集中在幂等的 `activate`：同一 agent 已注册时直接返回；插件重载后 `apply` 末尾遍历 `ctx.agents.list()` 对存活 agent 重新注册，`session/event` 兜底恢复漏掉的 agent，reviewer/memory helper 用创建时缓存的描述在重载后仍能识别。`activate` 先注册项目 skill provider 和项目 + 全局记忆上下文，再安装工具守卫并注册 Worker 工具；只读的 `knowledge_query` / `knowledge_get` 不在这里按 agent 注册，而是在插件 `apply` 时注册到应用级，所有角色（包括不使用本插件的预设）都可见；记忆与上下文注入不依赖 Worktree 是否已创建，非 Git 项目没有 Worktree 时同样注入（`index.js:132-393`、`index.js:47-51`、`index.js:262-267`、`src/helper-guard.js:37-54`、`src/memory.js`）。


Worker 调用 `create_worktree` 后，worktree 服务从记录的 base commit 创建隔离检出，目录和分支名为 `sl-<worktreeName>-<Task ID 前 12 位>`；Task 保存 `path`、`branch`、`baseCommit`、`repositoryRoot`、`sourceBranch`，状态改为 `running`，工作目录切到 Worktree（`src/worktree-tool.js:42-57`）。已有 Worktree 时只重新进入（`src/worktree-tool.js:28-39`）。非 Git 项目的 Task 记录 `git: false`，没有 Worktree，工具守卫从一开始就允许在项目根工作，`create_worktree` 不可用（`src/dispatch.js`、`index.js`）。merge 任务的 `task.mergeBranches` 与 `task.revertBranches` 由派发时解析（合并省略 `branches` 时取项目里所有未合并的 worker 分支，回退必须点名已合入 base 的分支），运行中收到的新合并、回退或 PR 请求会追加到对应列表；合并请求用 `merge_branch` 把记录的目标分支合入自己的 worktree 分支，回退请求用 `revert_branch` 撤销目标分支的 merge commit，审查后用 `request_merge` 记录意图，不直接改 base branch；PR 请求用 `request_pull_request` 记录仓库且不合并目标分支（`src/dispatch.js:220-254`、`src/merge-tool.js:19-178`、`src/pull-request.js:26-78`）。

Worker 的 subagent 结束时冻结工具调用能力：冻结后所有工具调用被拒，包括消息工具（`index.js:442-445`）。冻结由工具守卫执行：工具按模式和任务在激活时注册，条件不检查冻结（Host 在每个 step 先解析工具集，再跑 `agent/pre-step`；旧 Host 的 `when` 每步求值，`0.3.0-rc.1`、`0.3.0-rc.2`、`0.3.0-rc.3` 和 `0.3.0-rc.4` 忽略该参数，插件在激活时判定并在重开时再判定），因此被 follow-up 解冻的 Worker 在同一步就能看到并调用需要的工具（`index.js:295-320`、`index.js:330-344`）。冻结只限制这个 Worker agent 的工具调用，不把 Task 或它的 Worktree/会话标成不可恢复；`continue_worker` 会重新挂载会话并恢复执行（`src/continue.js:140-234`、`src/continue.js:509-517`）。report 任务在 `report_task` 交付报告时也会立即冻结同一个 worker；同一任务追加 follow-up 时 `continue_worker` 在送达后解冻它，follow-up 进入下一个 step 时再核对一次（`report_task` 可能在追加之后才执行）并把已交付的 `completed` 任务重新打开为 `running`，Worker 完成补充后再次调用 `report_task`（`src/continue.js:475-478`、`src/worker-reopen.js`、`index.js:137-157`）。Router 的 `stop_worker` 和面板停止走同一条路径：Task 先写成 `cancelled`，再用 `ctx.subagents.interrupt` 中断当前回合，保留 Session 记录以便打开查看；删除任务时会等待 worker 离开运行态后才移除记录（`src/worker-stop.js`、`src/worker-control.js`）。
### Reviewer

`review_worker_commit` 启动独立子代理，标签 `Independent code review`，工作目录为 Worktree；非 Git 项目为项目根，delivery 为 `caller`，深度 2；启动前在审查根目录补建缺失的 `./tmp`（`src/review.js:207-234`）。审查请求自动带上 Task 的 `attachmentPaths` 文本和 `files` / `images` 附件块；worker 仍可以在审查请求里额外附带本地截图，图片块追加在这些附件之后；接收方模型必须声明图片输入。

Git 项目 Reviewer 收到保存的需求、follow-up 文本、项目 + 全局记忆、base 与 head commit、Worktree 路径和自动转交的附件路径；merge 任务还会收到派发时解析的目标分支名与合并顺序，用于核对全部分支都已合入；提示词明确不附 diff，Reviewer 自己运行 `git diff <base>..<head>` 或 `git show <head>` 并读取改动文件（`src/review.js:95-131`）。非 Git 项目 Reviewer 收到需求、follow-up、项目 + 全局记忆和项目根；提示词说明没有 commit 和 diff，Reviewer 读取当前项目文件和工作区内容，裁决记为工作区标识 `workspace`。提示词还要求凡是能直接用结果验证的需求都实际运行验证：编译并复现报告的 bug、执行命令或 API、渲染页面或 UI 并查看截图，不能只凭读代码通过；运行生成的文件放进 `./tmp` 或在提交裁决前清理（`src/review.js:95-168`）。helper 守卫在子代理创建前登记改动范围，创建后只允许写改工具写 Worktree 下 `./tmp` 的临时文件，并按子命令和参数拒绝创建或改变分支、引用与历史的 git 命令，只读的 git 指令放行（`src/review.js:197`、`src/helper-guard.js:129-144`）。Git 项目审查结束复核 Worktree 的分支、干净工作区和 HEAD 未移动，未跟踪的 `./tmp` 临时文件或 `./out` 产物不算脏（`src/review.js:251`、`src/review.js:49-59`）；非 Git 项目没有 HEAD 可复核。

Reviewer 用 `submit_review` 记录裁决：内容「通过」是通过，其他内容记为审查意见。工具确认裁决存在、Reviewer 实际读过改动、Worker HEAD 未移动后，才写入 `review.head`、`review.reviewerSessionId`、`review.approved`（`src/review.js:242-257`、`src/review.js:276`）。

面板的 `review` 动作从活着的 Worker Session 对 `unreviewed` 的 HEAD 运行同一审查；通过后 Task 修正为 `awaiting-merge`，有意见则落到 `review-required`（`src/git-actions.js:480-502`）。

### Memory 角色

memory 角色是独立 helper 子代理，标签 `Distill memory`，delivery 为 `caller`，深度 2（`src/memory.js`）。触发时 Host 先把 Worker 会话写成可读记录，发给 memory 的消息只含记录路径和任务、角色、分支、Session、项目根等元信息、项目 skill 已用数量与 10 个上限，以及每条 skill 的名称和作者（`author: memory` 或 `none`），不含对话正文；memory 自己用 `read` / `grep` 读取，不使用 worker 提交的摘要；skill 的 description 只通过会话里的 catalog 获知，触发消息不写 skill 路径、description、正文或 skill 根目录，需要正文时按名调用 `skill` 工具；最终报告工具（`message_router`、`report_task`）保留工具名但省略参数（`src/memory.js`、`src/helper-guard.js`）。面板仍把这条请求显示为「收到任务消息」卡片，卡片正文是路径与读取指引。

| 属性 | 值 |
| --- | --- |
| 触发 | change worker 的最终 `message_router` 报告送达后自动触发一次；每个 Worker Session 最多一次 |
| 输入 | 会话记录路径 `~/.dsh/superagent-lite/task/archive/sessions/<sha256(Session ID)>.md`，以及任务、模式、角色、分支、Session、项目根等元信息、项目 skill 已用数量与 10 个上限和每条 skill 的名称与作者（`author: memory` 或 `none`）；消息里不含对话正文，memory 自己按路径读取记录（含各轮 follow-up 的 `[user]`、`[assistant]`、`[tool call]`、`[tool result]` 条目）；skill 的 description 只通过会话里的 skill catalog 获知，消息不注入 skill 路径、description、正文或根目录，需要正文时按名调用 `skill` 工具；记录中单条消息最多 4,000 字符，tool call 参数最多 500 字符，但不再受注入消息的总长上限约束 |
| 输出 | 全局 `userProfile`、`sharedSkills`；项目 `responsibilities`、`positioning`、`projectSkills`；技能项含 `name`、`description`、`content`，每个记忆字段和 skill content 最多 4,000 字符（超出由提取/写入路径拒绝且本次不写入），skill description 最多 500 字符，项目 skill 同时最多 10 个 |
| 知识库 | 分全局和项目两层；应用级 `knowledge_query` / `knowledge_get` 对所有角色开放：按当前项目合并全局 + 项目知识库，按关键词查（中英文分词，多词按命中关键词数排序）限定编号和上下文片段，再按限定编号取完整条目；memory 角色、report worker 和 Dream 另用 `knowledge_write` 按 `scope=global|project` 新增、纠正或删除；只有它们能写知识，report worker 与 memory 角色权限相同 |
| 不提取 | 密码、API key、token、凭据、个人数据、任务状态、一次性进度和指令 |
| 写入 | 只覆盖非空且与当前值不同的字段；skill 需要 name、description 和 content，同一作用域内名字不能重复；项目 skill 达到 10 个后只能复用已有名字更新，新建会导致整次提取在写任何字段和 skill 前被拒绝；全局写 `memory/global.json`，项目写 `memory/projects/<hash>.json`，skill 写到各自名字的 `SKILL.md` |
| 空结果 | 没有非空更新时不写；触发失败只记录警告，不阻塞最终报告 |

自动触发发生在报告送达之后，属于 Worker Session 而不是 Task 状态；它不改变 Task 状态或 Review 记录（`src/message-router.js`、`index.js`）。

写入的 skill 只对之后新派发的 Worker/Reviewer 可见。已运行或已结束的 Worker/Reviewer 会话保留启动时的 skill catalog：只由 `author: memory` 的 skill 新增、修改或删除构成的 catalog 更新会被拦截，不会因为 memory 写入而收到变更提醒并继续行动。拦截按会话（agent）与 skill 作者判断，与 Task 状态无关：running、报告 BLOCKED、resuming、awaiting-merge 的会话都不注入。归属直接来自 skill 文件的 frontmatter 作者，不再维护单独的名单；多个 memory skill 一起变化时全部按作者判断，作者缺失的 skill 变化照常发布（`src/skill-catalog.js`、`src/memory-store.js`、`index.js`）。安装 owner 可以在「记忆系统」标签页逐条删除记忆字段、memory skill 或知识条目；删除 skill 与写入一样只影响之后派发的会话，删除全局记忆字段后 Router 的全局记忆缓存立即刷新（`src/memory-panel.js`、`src/memory.js`）。

### Dream

Dream（内部标识仍是 `memory-consolidator`）是独立 helper 子代理，标签 `Dream`，`delivery` 为 `caller`，深度 2，父代理是项目仍活着的 Router Session，而不是某个 Worker（`src/memory-consolidator.js`、`index.js`）。它有两种触发：

- 手动：安装 owner 在「设置」标签页底部点「手动整理项目」，在二级选择界面勾选一个或多个项目（可多选也可单选）后点「立即整理」；面板对每个项目向 `/superagent-lite/memory-consolidator` 发送 `{"action":"run","projectRoot":"<绝对路径>"}`。Host 找到该项目最近任务所属的 live Router，登记 helper 期望并启动整理，HTTP 立即返回 202，面板轮询 `running` 列表和日志直到完成。
- 自动：全局 `settings.autoIntervalDays`（`null` 或 1、3、7、14、30，默认 `null` 即仅手动）和全局 `settings.mode`（`blacklist` 或 `whitelist`）决定是否参与：黑名单下 `listed` 为 `true` 的项目被排除，白名单下只有 `listed` 为 `true` 的项目参与。插件每小时的计时器读取所有已知项目，全局间隔为 `null` 时跳过全部，再按每个项目独立的 `lastAttemptAt` 判断是否到期，到期且能找到一个 live Router 时启动一次；一个项目的整理不会影响其他项目，也不会在某个 Router 回合里同步执行。每次开始、完成或失败都写一条带项目、触发方式和摘要的日志。

| 属性 | 值 |
| --- | --- |
| 输入 | 记忆文件路径（全局 `memory/global.json` 与项目 `memory/projects/<sha256>.json`）、memory 管理的全局/项目 skill 名称、作者与 SKILL.md 路径、当前项目 skill 总数与 10 个上限、健康度、知识库查询工具（知识条目和正文不注入），以及会话归档目录和按时间窗口与任务状态筛出的候选任务（标题、模式、状态、更新时间、会话记录路径、任务记录路径）；会话正文不注入，Dream 按路径用 `read` / `grep` 读取，知识用 `knowledge_query` / `knowledge_get` 查询并用 `knowledge_write` 写 |
| 固定流程 | 定位数据 → 定向读现有记忆 → 收集候选 → 回原始会话记录验证 → 合并/纠正/删除而非追加 → 压缩校验；重复出现的固定流程由 Dream 自行判断写成 skill，不另设 distill 角色 |
| 输出 | 记忆字段、skill、`deleteFields`、`deleteSkills`、`skipped` 和 `workflowCandidates`；知识用 `knowledge_write` 直接写；插件校验后经 `src/memory-store.js` 写入记忆和 skill，并按运行前后的知识差异计算固定摘要（候选、更新、删除、跳过、工作流候选、健康度） |
| 写边界 | 继承 memory helper 的只读守卫：`write`/`edit` 和会改文件的 shell 被拒绝，`knowledge_write` 工具与 memory helper 一样注册；记忆字段和 skill 由插件在结构化结果校验通过后执行，知识由 `knowledge_write` 直接写，不触碰项目源码 |
| 预算 | 记忆字段和 skill content 的 4,000 字符是硬限制，超出会拒绝整次整理且不写入任何字段或 skill；每个知识库 200 条、每条知识 2,000 字符、项目 skill 10 个、skill description 500 字符同样是硬限制，达到这些上限时 Dream 先删除过期/重复项再新增 |
| 状态 | `~/.dsh/superagent-lite/memory-consolidation.json` 保存全局模式和自动间隔、按项目根哈希分开的项目记录（名单归属、上次尝试/成功时间、触发方式、上次摘要、上次错误）和最近 50 条整理日志；插件内存里另有每个项目正在运行的去重标记和运行中的项目根列表 |
| 失败 | 没有 live Router 时手动启动返回 409；自动检查跳过该项目并等下一个小时；模型未完成或输出非法时记录错误，不写记忆字段，但已执行的 skill/知识删除可能保留 |

Dream 任务在插件内串行执行：多个项目同时到期或用户连续手动启动时按启动顺序排队，一次只创建一个 consolidator helper，避免同一 Router 的 helper 认领队列互相清除。Dream 显式使用 `superagent-lite-worker` 预设启动，因此继承该预设的共同边界与压缩角色表以及 `read` / `glob` / `grep` / `skill` 和只读 shell；触发消息第一行声明 `You are Dream.`，它只按 Dream 的职责、写边界和工具工作。它不继承 Router 的 persona 或路由工具，写改工具仍由只读 guard 拒绝。Dream 是 Router helper，不创建 Task，因此不进入启动队列，也不占面板「设置」的并发 worker 名额；它只和 worker 一起计入 DSH Host 的 `maxActiveSubagents`。

### 原始归档

Worker 每个回合结束时归档整个回合。`archiveWorkerTurn` 从 `turn/end` 向前找到同 `turn` 的 `turn/start`，取出这轮的完整事件，写到 `~/.dsh/superagent-lite/task/archive/<session+seq hash>.json`（`src/memory.js`、`src/memory-store.js`）。

| 字段 | 内容 |
| --- | --- |
| `turn` | Worker 回合号 |
| `startSeq`、`endSeq` | 该回合起止事件序号 |
| `references` | 每个事件从 1 开始的轮内编号、Session 序号和事件类型 |
| `events` | 完整事件快照 |

归档只由 Host 写入，其他模型工具没有专用读取入口；同一来源再次写入会覆盖该来源的记录。归档总占用受面板「设置」的存档占用上限约束：每次 `turn/end` 写入后按 `task/archive/` 的磁盘占用从最旧记录开始清理，直到不超过固定档位；运行中、未完成或仍可恢复的任务对应 Session 的归档保留；面板推导为已合并/已交付的任务按已完成释放归档，即使读路径没有把该状态写回记录。面板「一键清理」立即清理已完成、已取消任务及没有任务记录的归档，并返回清理条目数和体积（`src/archive-cleanup.js`、`src/settings-panel.js`、`src/memory-store.js`、`src/memory.js`）。change worker 的 memory 触发时还会写一份完整会话记录 `~/.dsh/superagent-lite/task/archive/sessions/<sha256(Session ID)>.md`，只把它的路径交给 memory 角色自行读取；记录按 Session 而不是按项目位置生成，因此 Git Worktree 和非 Git 项目目录都使用同一可读路径（`src/memory-store.js`、`src/memory.js`）。

## 并发

- 一个 Task 只有一个 Worker Session；follow-up 复用该 Session，不占第二个名额（`src/task-store.js:170-191`）。
- 并发 worker 上限来自面板「设置」，默认 3，范围 1–16；设置只影响之后启动的 worker（`src/worker-settings.js`、`src/launch-queue.js`）。它和 DSH Host 的 `maxActiveSubagents`（官方默认 8）是两层限制：Host 上限由 worker 与 review/memory/Dream 子代理共用，插件只读不写，插件队列按面板值判定 worker 名额（`src/subagent-capacity.js`）。Dream 是 Router helper，不创建 Task，不占面板的 worker 名额；`occupiedSlots` 只数 Task 记录。
- 名额内立即启动；超出插件上限的 Task 写为 `queued`，按创建时间排队，Worker 结束或失联释放名额后启动。Host 报 `ACTIVATION_LIMIT_REACHED` 时启动队列把 Task 退回 `queued` 并结束本轮，dispatch 返回排队结果，等待下一次 `pumpWorkers`；失败、取消或结束的 Task 不占名额；已经报告、还在跑 memory 收尾的 change Task 仍占一个名额，直到 Worker 回合真正结束。`starting`、`running` 或 `resuming` 超过 2 分钟没有活着的 Worker Session 时，插件启动扫描和每次 `pumpWorkers` 都会回收记录：先读 Review 结论、worker 分支和 Worktree HEAD，Review 通过且 HEAD 仍等于 reviewed HEAD 的落为 `awaiting-merge`，否则落为 `failed` 并写明是无 turn/end 还是会话在恢复前结束；失联的 `starting`/`resuming` 同时不再计入并发名额；记录保存最后写入进程的 `ownerPid`，其他仍存活的插件进程不会回收或启动它，DSH 未重启时其他对话不受影响，进程退出或 DSH 重启后仍按同一规则回收。派发、Task 结束、停止任务、Worker 释放名额或保存并发设置都会触发 `pumpWorkers`，面板下一次读取时显示回收后的状态（`src/launch-queue.js:54-134`、`src/launch-queue.js:250-273`、`src/subagent-capacity.js`、`index.js:520-521`）。面板在存在排队任务时每 3 秒静默轮询任务列表，该行随后就地转为运行中，不需要整页刷新；任务列表的「排队中」筛选可以单独筛出这些 Task，筛选后仍保留「排队中」标签和停止按钮。排队中的 Worker 开始执行时，启动队列向 Router 注入无需动作的状态通知；用户停止写入取消记录并发出无需动作的 cancelled 通知；Worker 回合失败时，`subagent/end` 写入 `failure` 并注入带 `status=failed`、`requiresAction`、`taskId`、`failure` 的失败通知，说明错误消息、错误码或缺少 Worktree 等检查结果，要求 Router 先用 `worker_status` 确认，能恢复则 `continue_worker` 同一任务，否则告知用户，不能只回「已知悉」；运行中或排队中的 Task 也可以停止：Router 用 `stop_worker`，面板发送 `POST /superagent-lite/tasks`（`action=stop`），Host 在 Task 锁内把状态写成 `cancelled`、中断 Worker 并立即释放名额，随后排队任务按顺序启动；任务行保留并带「已取消」标签，重复停止返回 200，已结束的 Task 返回 `409`。Reviewer 是 Worker 的子代理，不创建 Task，也不占 worker 名额，但计入 Host 名额（`src/launch-queue.js`、`index.js:442-518`、`client.js:835-868`、`src/board.js:23-71`、`src/task-store.js:127-149`、`src/worker-stop.js`、`src/worker-status.js`、`src/subagent-capacity.js`）。

- `mode=merge` 例外：同一 Router Session 和 Project 只有一个活着的 merge worker，新的合并、回退或 PR 请求追加给它，并发的 merge 派发按 Router 和 Project 排队；没有活 Worker Session 的残留运行中 Task 不参与追加（`src/dispatch.js`）。`remove_worker_branches` 不建 Task，但要删除的 Worktree 和分支与面板删除、合并共用 `src/merge.js` 的按 Project 根队列，不会与合并或另一次删除同时操作同一 checkout。
- Git 项目的同一 Project 下多个 Task 各用自己的 Worktree 并行；非 Git 项目没有 Worktree，多个 change 任务会直接共享同一目录，不应并发派发（`cordis.patch.yml:1-7`）。
- 嵌套深度由 Host 的子代理上限约束；Reviewer、memory 角色和 Dream 都以深度 2 启动（`src/review.js`、`src/memory.js`）。
- 面板的 Git 动作按 Task ID 串行，单次 HTTP 超时 15 分钟（`src/git-actions.js:124-134`、`src/board.js:243`）。
- 面板的合并、Worktree 删除和分支删除按 Project 根串行，共享 checkout 不会被两个面板动作同时切换；merge worker 的目标分支合并与回退发生在自己的 worktree 内，不占共享 checkout（`src/merge.js:58-70`、`src/merge-tool.js:19-178`）。
- 本 bundle 的 `worktree` 行配置 `retainOnArchive: true`，Worker 结束后保留分支和检出，供恢复和交付读取（`cordis.patch.yml:1-7`）；该行与官方 forge/tool-worktree bundle 共用 id `worktree`，DSH 按 id 去重，官方 bundle 的行排在后面时 `retainOnArchive` 取该行配置，可在 profile 的 `cordis.patch.yml` 给 `worktree` 行设置 `retainOnArchive: true`。

## 结束条件

change 和 merge 任务的 Worker 回合按以下顺序落定（`index.js:442-524`）；change 任务进入 `awaiting-merge` 的时点是 worker 向 Router 报告（`message_router`），不是回合结束：报告后的 memory 收尾期间 Task 已经处于 `awaiting-merge`，表中「落定」描述的是回合结束时记录的最终值。

| 条件 | 结果 |
| --- | --- |
| Worker 未以 `completed` 结束 | `failed` |
| Git 项目没有 Worktree（merge worker 的 PR 意图除外） | `failed` |
| Git 项目 Worker 结束但没有通过的 Review，或 HEAD 不再等于 reviewed HEAD（PR 意图的目标分支审查在投递时逐个校验） | `review-required` |
| Git 项目 Review 通过且 HEAD 仍匹配 | `awaiting-merge`，随后按记录的 `deliveryIntent` 执行：`merge` 合入 base branch 后落 `merged`，`pull-request` 按分支逐个开 PR 后落 `awaiting-ci` |
| Git 项目结束后的 HEAD 检查或实际投递抛错 | `delivery-blocked` |
| 非 Git 项目 Worker 结束且 Review 通过 | `completed` |
| 非 Git 项目 Worker 结束但没有通过的 Review | `review-required` |

非 Git 项目没有 commit 和 HEAD 可比较，Review 记录工作区标识 `workspace`；审查通过就是交付完成，不再进入 `awaiting-merge` 或 `merged`（`src/review.js`、`index.js`）。

续派发不清空 Review：`continue_worker` 只把状态改为 `resuming`，保留 `review` 记录；Worker 回合结束时再按上表比较 `review.head` 与当前 HEAD，HEAD 变化则旧批准自动失效，HEAD 未变则旧批准仍然有效。

`awaiting-merge` 表示 reviewed 工作已经交给 Router，不是 Task 的结束；change 任务在报告时就进入，随后的 memory 收尾仍在该 Worker 回合内。merge worker 自己把 reviewed merge commit 合入 base branch 后，目标分支的提交就成为 base branch 的祖先；面板读取这些原任务时按「已包含在基础分支」收尾。Task 到 `merged` 的路径有三种：

- 用户明确授权后由 merge worker（没有运行中的就新派发，已有则追加目标）把 reviewed merge commit 合入 base branch；回退请求的 reviewed 分支包含撤销目标分支 merge commit 的 revert 提交，合入后 base branch 得到回退结果（`src/merge-tool.js:19-78`、`src/landing.js:389-405`）；也可以由面板行内合并执行本地 `git merge --no-ff --log`，合并提交带上分支的功能性 commit 信息（`src/merge.js:74-153`、`src/git-actions.js:504-528`）。
- 精确匹配的 PR 在 GitHub 上被合并，面板读取时只在显示层显示为 `merged`，不写回存储状态；发送 PR 动作遇到这种 PR 时仍会落盘为 `merged`（`src/git-actions.js:206-241`、`src/git-actions.js:548-557`）。
- 面板读取时发现 worker HEAD 不是基础 commit，且已包含在基础分支中，只在显示层按已完成展示；worktree 已不在时改用记录的 reviewed HEAD 核对。存储状态属于 `review-required`、`awaiting-merge`、`awaiting-ci`、`merge-queued`、`publishing`、`merging`、`delivery-blocked` 时也不会因读取而回写 `merged`；`continue_worker` 会在每次投递前核对记录里的 worker 分支是否已合入 base 或已删除（包括手工删除且没有 `branchDeletedAt`、worker 仍在运行和没有 approved review 的情况），归档清理按推导出的已完成状态释放存档。没有自有提交的分支不算合并（`src/git-actions.js:375-388`、`src/continue.js:165-196`、`src/continue.js:204-234`、`src/archive-cleanup.js:8-18`）。「分支 / worktree」标签页用同一合并判定核对分支 tip 是否已进入 base branch，已合入的分支即使记录仍是 `awaiting-merge` 也显示「已完成」；列出清单和删除 Worktree 后返回的行视图都不写回记录（`src/git-actions.js:687-753`、`src/git-actions.js:758-782`）。

report 任务在 `report_task` 执行时到 `completed` 并冻结 worker；回合结束仍未调用 `report_task` 时到 `failed`：正常结束的失败原因是 `Report-only task ended without report_task`，回合本身失败时还会带上 `turn/end` 的错误消息并注明没有 `report_task`（`src/report-tool.js:86-94`、`index.js:471-475`）。已交付的 report 任务被追加 follow-up 时会从 `completed` 重新打开：运行中的 worker 由 `continue_worker` 当场解冻，follow-up 进入下一个 step 时任务回到 `running`；已结束的 worker 先回到 `resuming`，再由同一 step 的开头改为 `running`，Worker 完成后再次调用 `report_task` 交付更新后的报告。面板读取带 `report` 记录的任务时，已结束的按「仅回答」收尾（存储状态不写回，过期的交付状态显示为 `completed`），被 follow-up 重新打开的 `running`/`resuming` 显示运行中；两种情况都不进入分支、审查或合并推导，仍在运行且没交付报告的 report 任务显示运行中，失败则保持失败（`src/git-actions.js:336-348`、`src/status.js:23-30`）。

Router 可以用 `stop_worker` 停止运行中、排队中或已经报告但 worker 仍在跑 memory 收尾的 Task，安装 owner 也可以从面板停止或删除 Task。停止把 Task 写成 `cancelled` 并中断 worker，名额立即释放，记录保留；删除会先停止并等待 worker 离开运行态，再移除记录和 worker 会话映射，不回收 worker 分支或 Worktree；删除前把项目根写进 `~/.dsh/superagent-lite/projects.json`，所以分支标签页不依赖这些任务记录仍存在。`merging` 或 `publishing` 中的 Task 不能删除。等待超过 10 秒时删除返回 `409`，记录保留。任务标签页的「一键删除」对当前状态筛选和当前所选项目（未选择项目时为全部项目）里的任务逐条复用同一删除路径（选「全部」时删全部，选其他状态时只删该状态的任务），`merging` 或 `publishing` 中的 Task 由 Host 拒绝并保留，成功行就地移除、失败行保留并显示错误（`src/board.js:23-128`、`src/worker-stop.js`、`src/worker-control.js:22-42`、`src/task-store.js:108-149`、`src/project-store.js`、`client.js:1214-1248`、`client.js:1685-1695`）。

面板的「分支 / worktree」标签页对带 Worktree 的行提供一步删除：「删除 worktree 和分支」在同一个按项目根串行的上下文里先移除干净的工作树，再删除分支（仍被其他工作树检出的分支由 git 拒绝并报告持有者），并清空 `worktree`、记录 `branchDeletedAt`，任务标签页把非失败任务显示为已完成；任务记录本身和项目都保留，没有任务记录的孤儿对象同样可删。也可以先「删除 worktree」只移除检出并保留分支，确认后对应行仍留在标签页里，之后用「删除分支」单独删分支。项目根来自任务记录和项目登记（派发时、删除任务前写入），所以删光项目任务不会让这些对象消失。任务处于运行中时这些动作都禁用并拒绝，脏工作树（沿用既有措辞，绝不 `--force`；`./tmp` 和 `./out` 下未跟踪临时/产物文件不算脏，移除前清掉）、仍被任何工作树检出的分支以及不是本插件创建的对象也会被拒绝；工作树已删但分支删除失败时明确报错并说明残留的分支。标签页的「一键删除」对当前所选项目里的全部对象逐条复用这些删除路径（有 Worktree 的走一步删除，其余只删分支），运行中任务的行由 Host 拒绝并保留，成功行就地移除、失败行保留并显示错误（`src/branches-panel.js:15-72`、`src/git-actions.js:679-825`、`src/merge.js:219-290`、`src/project-store.js`、`client.js:1098-1179`、`client.js:2308-2372`）。

面板的「删除分支」不要求 Task 已合并。它只在一个 Task 仍有 worker 分支时出现；运行中的 Task 不能删除分支。删除先移除该 Task 登记且干净的工作树，再删除分支，记录 `branchDeletedAt` 并清空 `worktree`；工作树有未提交改动、移除失败或分支仍被其他工作树检出时拒绝（`./tmp` 和 `./out` 下未跟踪临时/产物文件不算脏，移除前清掉）。删除后非失败的 Task 显示为已完成，失败 Task 保持失败（`src/merge.js:165-214`、`src/git-actions.js:349-355`）。Router 的 `remove_worker_branches` 复用同一组删除函数和限制：Task ID 按记录找到分支，直接给分支名时只接受本插件创建的 `sl-*` 分支或 `.agents/worktrees/` 下的 Worktree（`src/remove-tool.js:27-94`）。

不需要 Worker 的输入不是 Task：明确要求做某件事的输入和需要核实的问题都是任务；顾虑、评论、信息性说明，和能从对话或已有知识直接回答、无需核实的提问不是任务，`dispatch_worker` 收到 `mode=answer` 时直接返回未委派，不建 Worktree、不建 Task、不写 Task 记录，也不接受 `project`，回合直接回答或只追问一个澄清问题；独立的 `remove_worker_branches` 同样不建 Task 或 Worker，但会删除指定的 worker 分支和干净 Worktree；需要核实的问题，或用户明确要求的查询、诊断、查证、编译、构建或命令执行等不改项目文件的任务作为一个新任务时走 `mode=report`，各自创建 report Task 并启动独立 worker（`src/router-prompt.js:5-6`、`cordis.patch.yml:29-32`、`src/dispatch.js:331-334`、`src/remove-tool.js:27-94`）。


## 失败与恢复

### Worker 回合失败

回合没有以 `completed` 结束，或 change/merge 任务没有 Worktree，Task 落为 `failed`，记录 `stopReason`、`finishedAt` 和可读的 `failure`：worker 回合的错误取 `turn/end` 的错误消息和错误码，`max-tokens`/`aborted`/`refusal` 也转成对应措辞，没有 Worktree、report 任务没有 `report_task` 等插件检查结果写明缺什么；Worker 冻结（`index.js:434-439`、`index.js:442-524`、`src/worker-status.js:34-61`）。写入失败的同时插件向 Router 注入一条带 `status=failed`、`requiresAction`、`taskId`、`failure` 的 `superagent-lite-worker-status` 通知（`index.js:459-463`），`worker_status` 和面板显示同一段原因；失败任务被继续并进入运行中、审查、合并或完成状态时清除旧 `failure`，读取视图也只对当前为失败状态的 Task 返回失败原因，失败后经继续执行完成的任务显示「已完成」且不再显示旧失败；失败通知需要 Router 按提示词处置（`worker_status` 确认后 `continue_worker` 或告知用户，不能只回已知悉）。这与用户停止不同：`cancelled` 只由 Router 的 `stop_worker` 或面板停止写入并清空 `failure`，worker 被主动中断且名额立即释放，面板把它按失败显示；`failed` 表示回合失败，`delivery-blocked`/`merge-conflict` 表示交付被自动阻塞，三者不会互相覆盖。

已有 Worktree 的 Git 项目 `failed` Task 可以用 `continue_worker` 恢复，恢复把任务推进到 `running` 时清除旧 `failure`，新回合再次失败会写入新的原因；BLOCKED 在创建 Worktree 前就结束的 Git change/merge Task（`failed`、没有 Worktree）也可以恢复，续派发消息会要求 Worker 先创建 Worktree。非 Git 项目的 `failed` 或 `review-required` Task 没有 Worktree，但项目根仍在，同样可以恢复；report 任务用只读检查、只允许在 `./tmp` 下写临时文件并在 `./out` 放生成的产物、联网检索、按 memory 同权限维护知识库（有明显可复用结论时可写）和 `report_task` 的恢复消息，已经交付过报告的 report 任务同样可以恢复，恢复后再次 `report_task` 交付更新。非 Git 项目在派发后才变成 Git 仓库（`git init` 并提交）时，恢复会先重新读取项目根的 Git 事实，把 Task 切换为 Git 模式并写入当前基础分支和基础 commit，Worker 改为先创建 Worktree；排队中的任务在启动前也会这样切换。Task 处于 `resuming` 时再次追加指令会继续恢复中的会话，不会被当作不可恢复。`queued` 或 `starting` 的 Task 还没有 Worker 回合，`continue_worker` 先把要求记录为待启动 follow-up，Worker 启动后按顺序在 dispatch 消息之后送达，不需要稍后重试。每次投递（worker 仍在运行时也一样）都先核对记录里的 worker 分支：已合入 base、`refs/heads/<branch>` 已不存在（包括手工 `git branch -D` 且没有 `branchDeletedAt`）或记录了 `branchDeletedAt` 时直接报错，不投递也不改任务记录；恢复已结束的 Task 时，记录的 Worktree 已不存在，或处于 `awaiting-ci`、`publishing`、`merging`、`delivery-blocked` 等交付状态仍拒绝恢复，只能重新派发；没有 approved review 时同样核对（`src/continue.js:165-196`、`src/continue.js:480-504`、`src/continue.js:509-517`、`src/git-mode.js`）。

### 审查未通过

Review 记录保留 `approved: false`，Task 落为 `review-required`。Worker 修完问题、再次提交并再次调用审查工具。`continue_worker` 会把 Task 改为 `resuming`，保留旧 Review 记录，再发送精简续派发消息：第一行角色声明、任务标识、复用 `DATA_RULES` 等的不可变规则和唯一权威的 follow-up；只有检测到上下文被压缩时才回放原需求。之后 HEAD 是否仍等于 `review.head` 决定旧批准是否有效，HEAD 变化时旧批准自动失效（`src/continue.js:266-363`、`src/continue.js:509-517`）。

### Host 重启或插件重载

Task 记录保存在 `~/.dsh/superagent-lite/`，Worktree 保存在项目的 `.agents/worktrees/`。存储状态仍在 `starting`、`running` 或 `resuming` 但没有活着的 Worker Session 时，面板显示「运行中」并带「未确认」标签；`queued` 显示「排队中」，不算未确认（`src/board.js:140-159`）。其中失联的 `starting`、`running` 或 `resuming` 超过 2 分钟仍没有活着的 Worker Session 时，插件启动时先扫描一次，之后派发、Task 结束、停止任务、Worker 释放名额或保存并发设置触发的 `pumpWorkers` 也会扫描：读 Review 记录、worker 分支和 Worktree HEAD，Review 通过、分支存在且 HEAD 与 `review.head` 一致时落为 `awaiting-merge`，否则落为 `failed`，失败原因写明「无 turn/end」或「会话在恢复前结束」。回收在 Task 锁内复核状态和活 Session，因此幂等，也不会动真正在跑的会话；`ownerPid` 属于其他仍存活进程的记录同样跳过回收与队列启动（`src/launch-queue.js:54-134`、`src/launch-queue.js:250-273`、`index.js:520-521`）。任务停止后保留 `cancelled` 记录并显示「已取消」标签；旧版本排队取消留下的墓碑保存在 `tasks/cancelled/`，只供 `worker_status` 查询。这样的残留 merge Task 不会被新的 merge 请求追加；新的请求会新派发 merge worker。

`continue_worker` 可以唤醒空闲 Worker；派发调用遇到 `starting` 或 `failed` 的同名 Task 会被拒绝，需要新的输入；已有 `queued` 的同名 Task 直接返回，不重复入队（`src/dispatch.js:340-348`）。


### GitHub 交付失败

发送 PR 失败时，Task 标为 `delivery-blocked`，错误写入 `failure`；已创建的 PR 保留链接。发送 PR 动作中精确匹配的 PR 被关闭时也落为 `delivery-blocked`，已合并时落为 `merged`（读取面板只显示这些事实，不写记录）。发送 PR 与合并共用同一套状态、审查和 HEAD 前置校验，唯一额外条件是 `gh` 登录和 GitHub remote（`src/delivery.js:38-53`、`src/git-actions.js:552-557`）。

GitHub 写入不自动重试。PR 尚未创建时的发送失败可以从 `delivery-blocked` 重试；一旦 `prUrl` 已存在，再次发送会复用同一 HEAD 的 PR（`src/github.js:70-89`）。

### 本地合并失败

预检失败时 Task 仍是 `awaiting-merge`，用户可以修正目标 checkout 后重试。`git merge` 已经执行但失败时，Task 标为 `delivery-blocked`，并提示检查目标；之后不再是 `awaiting-merge`，面板合并会拒绝，直到用户处理目标并开始新的工作（`src/merge.js:93-152`）。

### follow-up 发送失败

发送失败会删除刚记录的要求。只有本次把已结束的 Task 重新打开时标为 `failed`，原本已交付报告的 report 任务保持 `completed`；目标是运行中的 Task 时保持 `running`，恢复中的 Task 保持 `resuming`；排队或启动中的 Task 记录待启动 follow-up 并在 Worker 启动后按顺序送达，记录或投递失败时保持原状态并回滚这次新增的授权（`src/continue.js:398-421`、`src/continue.js:488-548`）。

### 未完成的工作

无法继续的 Worker 报告 `BLOCKED`：具体阻塞、已经尝试的内容、需要人提供的一个决定或资源。工作未完成但可继续的报告 `INCOMPLETE`，并说明剩下什么。`message_router` 的报告文本本身不设置 Task 状态；报告送达后插件才按审查结果把 review 已通过的 change Task 写成 `awaiting-merge`，其余状态仍由回合结束的生命周期事件写；BLOCKED 结束的回合通常落到 `failed` 或 `review-required`，这两种 Task 以及没有 Worktree 的 BLOCKED Task 都能被 `continue_worker` 恢复，冻结的只是原 Worker agent 的工具能力（`src/worker-prompt.js:13-17`、`index.js:288-290`、`index.js:442-524`、`src/continue.js:140-234`）。
