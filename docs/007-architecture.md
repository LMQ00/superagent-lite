# 007 架构

这份文档把 [001 领域模型](001-domain.md) 的概念映射到文件、服务和数据。先读「核心流程」和「依赖规则」，再把「模块」与「测试」两张表当索引用。它建立在 [000 原则](000-philosophy.md) 到 [006 部署](006-deployment.md) 之上。

## 核心流程

Host 插件 `index.js` 管理 Worker 生命周期、记忆注入、记忆整理触发和面板路由；Router 插件 `router.js` 注册派发工具、worker 管理工具（`continue_worker`、`stop_worker`）、任务状态查询工具 `worker_status`、分支/worktree 查询工具 `branch_status`、独立删除工具 `remove_worker_branches`、全局记忆上下文和每轮路由提醒。report 任务用 `report_task` 交付结论后冻结 worker，并可用 `knowledge_write` 按 memory 同权限维护知识库；继续同一任务时 `continue_worker` 先解冻，follow-up 进入下一个 step 时再把已交付的 `completed` 重新打开并再次解冻（`report_task` 可能在追加之后才执行），Worker 完成补充后再次交付（`src/continue.js:475-478`、`src/worker-reopen.js`、`index.js:137-157`）。merge 任务的目标分支由 Worker 调用 `src/merge-tool.js` 的 `merge_branch` 合入自己的 Worktree 分支，回退目标由 `revert_branch` 撤销 merge commit，然后记录交付意图；worker 结束且审查通过后，`index.js` 的 `subagent/end` 经 `src/delivery-runner.js` 执行最终合并或按分支逐个开 PR，分别调用 `src/merge.js` / `src/pull-request.js`；merge worker 的 shell 落地命令一律拒绝。用户明确要求的删除由独立的 `src/remove-tool.js` 在 router 调用里直接走 `src/merge.js` 的删除函数，不经过 Worker。面板的 `merge`、`publish`、`review`、`delete-branch` 动作由 `src/board.js` 交给 `src/git-actions.js` 执行。Dream 由面板底部的手动项目选择器或插件计时器按全局间隔和各项目到期时间触发，作为 Router 的只读 helper 运行，不创建 Task、不占面板的并发 worker 名额；它读取候选会话记录后把记忆字段和 skill 变更交给 `src/memory-consolidator.js` 校验并经 `src/memory-store.js` 落盘，知识用 `knowledge_write` 直接写。两个入口都通过 `ctx` 使用 DSH 服务，源文件不 import DSH 包（`index.js:1-548`、`router.js:1-23`）。

```mermaid
flowchart TB
  U[用户输入] --> R[Router Session]
  R -->|dispatch_worker / continue_worker| DSP[src/dispatch.js / src/continue.js]
  R -->|stop_worker| STP[src/worker-stop.js]
  R -->|remove_worker_branches| RMV[src/remove-tool.js 删除 worker 分支和 Worktree]
  DSP --> TR[(Task 记录)]
  DSP --> W[Worker Session]
  W --> WT[Worktree]
  W -->|review_worker_commit| RV[src/review.js]
  RV --> HR[独立 Reviewer]
  HR -->|submit_review| RV
  W -->|message_router| R
  W -->|merge_branch / revert_branch| MT[src/merge-tool.js]
  W -->|subagent:end 交付意图| DR[src/delivery-runner.js]
  DR --> M[src/merge.js]
  DR --> PRQ[src/pull-request.js]
  TR --> GA[src/git-actions.js]
  TR --> B[src/board.js]
  B --> C[client.js 面板]
  C -->|merge、publish、review、delete-branch、delete-task| B
  B -->|merge、publish、review、delete-branch| GA
  GA --> M
  GA --> GH[src/github.js]
  GA --> RV
  M --> CO[(Project checkout)]
  GH --> PR[Pull request]
  PRQ --> PR
  R --> TG[src/turn-guard.js]
  R --> RP[src/router-prompt.js]
  W -->|最终报告| ME[src/memory.js]
  W -->|每轮 turn/end| AR[(原始归档)]
  W -->|触发时写入会话记录| AR
  ME -.->|按路径读取| AR
  ME --> MS[src/memory-store.js]
  MC[src/memory-consolidator.js] -->|候选会话记录| AR
  MC -->|结构化变更| MS
  R -->|手动/自动触发| MC
  MS --> MF[(全局 + 项目记忆、skill、全局 + 项目知识库)]
  MS -.->|项目 + 全局注入| W
  MS -.->|全局注入| R
  MS -.->|审查时注入| RV
```

## 核心模块

### `index.js`

Host 生命周期入口。注册主体是幂等的 `activate`：`agent/created`、`apply` 末尾对 `ctx.agents.list()` 中存活 agent 的重放和 `session/event` 兜底都调用它，所以插件重载丢掉旧注册后能重建；reviewer/memory helper 的认领描述会被缓存，重载后仍按 helper 处理（`index.js:182-394`、`src/helper-guard.js:37-54`）。它为 Worker Session 找到 Task，把 `starting` 或 `resuming` 改为 `running`，安装工具守卫，按条件注册 `create_worktree`、`review_worker_commit`、消息和报告工具（report 任务不注册 `message_router`，只用 `report_task` 收尾）；`knowledge_query` 与 `knowledge_get` 在 `apply` 一开始就注册到应用级上下文，所有角色（包括不使用本插件的预设）都可见（`0.3.0-rc.3` 及之后的内置 `chat` 预设只放行 `web_search`/`web_fetch`，`chat` 会话按 Host 预设限制不呈现这两个工具）；执行时按 Task 的 projectRoot（worker/memory/reviewer）或当前工作目录（Router 及其他预设）解析项目知识库（`index.js:47-51`、`src/memory.js:411-422`）。如果 Task 已被面板停止成 `cancelled`，它不会写回 `running`，而是直接中断新 agent。Host 在每个 step 先解析工具集、再跑 `agent/pre-step`，所以 Worker 工具按模式和任务在激活时注册；旧 Host 接受每步 `when` 条件，`0.3.0-rc.1` 及之后的 `ctx.tools.register()` 只接收定义，插件就在注册时判定条件，并在 worker 重开（非 git 任务改用 worktree 流程）时重新判定（`index.js:330-344`、`index.js:379-384`），冻结只由工具守卫拒绝调用；`agent/pre-step` 在 Worker 收到 router 的 `agent-message`、且状态为 `starting`/`resuming` 或已交付报告的 report 任务 `completed` 时先把状态推进到 `running` 并解冻 worker（follow-up 必须能执行工具；`report_task` 可能在追加指令之后才执行，因此解冻不能在追加时一次完成），其它状态不复活也不解冻（`index.js:137-157`、`index.js:295-320`、`index.js:321-385`）。report worker 的守卫放行项目 checkout 内的只读检查工具、`./tmp` 和 `./out` 下的 `write` / `edit`、checkout 之外的只读检索工具（网页搜索、网页读取、知识库和后台任务查询）以及 `knowledge_write`（与 memory 同权限，可新增、纠正、删除），继续拒绝这两个目录以外的写改文件、创建 Worktree、提交和改变 HEAD；其余 Worker 仍须先进入分配的 Worktree，但只读的 `knowledge_query` / `knowledge_get` 和用于上报 BLOCKED 的 `message_router` 在 Worktree 之前就能用；`review_worker_commit`、`merge_branch` 与 `revert_branch` 也在 Worker 活跃时提前可见，调用时因缺 Worktree 被明确拒绝。它为已认领的 Reviewer 注册 `submit_review`，为 memory 角色和 Dream helper 注册 `knowledge_write`，两者都只安装只读守卫并让它们使用应用级知识读取工具；report worker 也单独注册 `knowledge_write`，但项目文件仍只读；它创建 Dream 实例、启动每小时自动检查，并在 teardown 时停止计时器。并注册 `/superagent-lite/tasks`、`/superagent-lite/git`、`/superagent-lite/worker-settings`、`/superagent-lite/memory`、`/superagent-lite/memory-consolidator` 和 `/superagent-lite/branches` 六个路由；新 Host 的 `connection.admit` 从调用方 fiber 读取 `connection.authentication`，所以这些路由只在注入了该服务的上下文注册，旧 Host 则靠自带的 `requestRejection` 判断走无需该服务的注册路径；两条路径分别在 `0.2.2-rc.1` 到 `0.2.2-rc.5`、`0.2.3-alpha.1`、`0.3.0-rc.1` 到 `0.3.0-rc.5`、`0.4.0-alpha.1` 到 `0.4.0-alpha.3` 和 `0.4.0-rc.1` 的真实安装包上验证六个端点返回 `200`（`index.js:73-112`）。任务停止由 `stopWorker` 完成；删除任务时先停止并等待 worker 离开运行态。它把项目 + 全局记忆注册为 Worker 的必需运行时上下文，并在 Worker 创建时读取。插件启动时扫描一次旧记录，之后启动队列在派发、Task 结束、停止任务、Worker 释放名额和保存并发设置时调用 `pumpWorkers`；启动扫描和每次 pump 都会回收失联超过 2 分钟且没有活着 Worker Session 的 `starting`、`running`、`resuming` Task：读 Review 记录、worker 分支与 Worktree HEAD，Review 通过且 HEAD 匹配时落为 `awaiting-merge`，否则落为 `failed` 并释放名额；Task 记录保存最后写入进程的 `ownerPid`，`ownerPid` 属于其他仍存活进程的记录既不被回收也不被该进程启动或计入名额，所以共享存储的第二个插件进程不会在 DSH 未重启时改动其他对话的 Task；Host 子代理池满时启动队列把 Task 退回 `queued`，不把这次限额当作失败（`index.js:520-521`、`index.js:547`、`src/launch-queue.js:54-134`、`src/launch-queue.js:250-273`、`src/subagent-capacity.js`）。
`subagent/end` 收尾 change 和 merge 任务：已经在报告时落为 `awaiting-merge` 的 change 任务只补结束原因；其余回合落为 `review-required`、`awaiting-merge`、`failed` 或 `delivery-blocked`；merge 任务的合并或 PR 意图在审查通过且 worker 结束后由 `runRecordedDelivery` 执行，分别落为 `merged` 或 `awaiting-ci`；report 任务未交报告则 `failed`。`session/event` 把事件交给派发守卫，并在 Worker 的 `turn/end` 触发原始归档。它不决定路由，也不编辑项目文件。

### `router.js`

装载时先刷新并注册全局记忆上下文，再注册 `dispatch_worker`、`continue_worker`、`stop_worker`、`worker_status`、`branch_status` 和 `remove_worker_branches`；`continue_worker` 与 `stop_worker` 是已有 worker 的管理工具，前者追加要求，后者直接终止当前执行并把 Task 写成 `cancelled`，走后端与面板相同的停止路径（`src/worker-stop.js:39-74`）。它还把路由提醒注册为 order `175` 的必需运行时上下文，只做兜底：提醒路由每个任务、每新任务一次 `dispatch_worker`（独立任务同轮并行）、同任务 `continue_worker`、`stop_worker`、状态/分支问题用 `worker_status`/`branch_status`、明确删除用 `remove_worker_branches`、非任务用 `mode=answer`，以及 worker 报告交付一次、失败/意外停止通知先 `worker_status` 确认再 `continue_worker` 或告知用户、绝不只回已知悉、用户停止的 cancelled 不重开；标题用中性的 `Routing reminder for this turn:`。具体工具选择在 Router persona，机制和返回在工具描述，字段约束在参数描述；模式和参数语义只在 `dispatch_worker` 描述与参数说明里。提醒在每轮首次装配时写入本轮时间标记并缓存到该轮结束，使运行时上下文快照每轮变化、在 GUI 中每轮可见（`src/router-prompt.js:1-41`、`router.js:22`）。Router persona 按 `Always`、`## Handling`、`## Tools`、`## Authorization`、`## Replies`、`## Examples` 分层：明确允许直接调用的插件工具只有 `dispatch_worker`、`continue_worker`、`stop_worker`、`worker_status`、`branch_status`、`remove_worker_branches`（以及用户要求 skill 时的 skill 工具），按输入类型给动作（`mode=merge` 显式区分默认 `operation=merge`、`operation=revert` 和 `operation=pull-request`，示例覆盖三种操作）并保留「可自行解决的 worker 错误/阻塞通过路由解决」的规则。Router 只读取全局记忆；Router 预设的 skill 根也只保留全局 skill 根。`worker_status` 查询本 Router Session 派发的任务（可跨项目），按项目分组，返回 Task ID、标题、项目路径、模式、Worker Session 和存储状态；`branch_status` 为任务所在的每个 Git 项目只读列出 worker 分支和 worktree（分支名、对应 Task ID、tip、worktree 路径、是否已合入 base、worktree 是否干净）；两者都不派发工作（`src/worker-status.js`、`src/branch-status.js`、`src/project-scope.js`）。`dispatch_worker` 的 `mode=merge` 把合并目标分支解析后写入 Task 的 `mergeBranches` 和 `mergeOperation`；`operation=revert` 时改为解析已合入 base 的分支并写入 `revertBranches`，`operation=pull-request` 解析目标分支并写入 `mergeBranches`，使用独立 PR 模板。合并/PR 的 `branches` 省略取项目里所有未合并的 worker 分支，点名时只解析这些目标；回退必须点名目标且每个目标都要能在 base 上找到 merge commit。同一 Router Session 和 Project 没有运行中的 merge worker 时启动一个新的；有则先检查 operation 兼容性（运行中的是 PR 任务时不接受合并/回退，运行中的是合并/回退任务时不接受 PR），兼容才把目标追加到该 Task 并按 operation 生成对应的追加消息（`src/dispatch.js:175-239`、`src/dispatch.js:108-174`）。`remove_worker_branches` 不创建 Task 或 Worker，直接用 `branches` 里的 Task ID 或分支名调用 `src/merge.js` 的删除函数；可用可选的 `project` 指定项目，省略时用 Router 当前目录（`src/remove-tool.js:27-145`）。它不持有 Task 记录。



### `src/memory.js`

定义记忆字段、注入文本、memory 角色提示词、多个命名 skill 的提取流程、面板读取/删除视图、全局/项目知识库查询/读取/写入工具和轮次归档。Worker 和 Reviewer 读取项目 + 全局记忆；Router 只读取全局记忆。memory 触发时先把 Worker 的完整会话写成 `task/archive/sessions/<sha256(Session ID)>.md`，触发消息只带记录路径、任务/角色/分支等元信息、项目 skill 已用数量与 10 个上限，以及每条 skill 的名称和作者（`author: memory` 或 `none`），memory 自己按路径读取；最终报告工具的参数不进入记录。skill 的 description 只通过会话里的 skill catalog 获知；触发消息不含 skill 路径、description、正文或 skill 根目录，需要正文时按名调用 `skill` 工具。提示词要求项目 skill 最多 10 个、达到上限只复用已有名字更新，并写明知识、事实、经验、结论进知识库（广泛适用写全局，项目专属写项目）而 skill 只放可复用固定流程。提取结果先按项目、再按全局批量写 skill，项目 skill 超限会在写任何字段前失败，不产生半写入。知识库通过应用级 `knowledge_query` / `knowledge_get` 按当前项目读取全局 + 项目知识、所有角色可见，通过 `knowledge_write` 指定 `scope=global|project` 写入，只有 memory 角色、report worker 和 Dream 能写，report worker 与 memory 同权限；面板的删除视图从这里清空记忆字段、删除 memory 管理的 skill 和知识条目（`src/memory.js`）。

### `src/memory-store.js`

保存全局记忆、项目记忆、全局知识库、按项目根哈希分文件的项目知识库、全局/项目 skill 文件、原始归档和 memory 读取的会话记录；项目 skill 目录同时写入 `.git/info/exclude`，避免弄脏项目 checkout。Worker 和 Reviewer 创建时会在各自 scope 注册一个 project-skill provider，从项目 checkout 读取所有由 memory 管理的项目 skill，供 catalog 使用。`writeSkill` 以 `name` 决定目录，在 frontmatter 写入 `author: memory`；既有固定名字没有 author 时仍可读取和更新，写入时补上 author。同名文件已有其他作者时拒绝写入，不静默覆盖。`writeSkills` 在一次 skill 根锁内先校验整批名字、作者冲突和 `MAX_PROJECT_SKILLS = 10` 的项目 skill 上限，再写文件，因此超限批次不会留下部分 skill；达到上限后只允许更新已有项目 skill 名字，新建被明确拒绝。`projectSkillCount` 统计项目下所有可解析的 skill 目录（包括非 memory 管理的目录），供提示词报告当前用量；`readSkillAuthors` 列出全部全局/项目 skill 的名称和作者（`memory` 或 `none`），供提示词逐条标注归属。`deleteSkill` 按名字删除该 skill 的目录和 `SKILL.md`；`deleteMemoryField` 清空记忆字段；`memoryAuthoredSkillNames` 直接扫描 skill 文件并只收集 `author: memory` 的名字，供 catalog 归属判断使用。全局记忆和全局知识库各是一个 JSON 文档；项目记忆和项目知识库都按规范化项目根哈希分文件；记忆字段和 skill 正文的 4,000 字符在提取与写入路径都强制校验（超出拒绝且不产生部分写入），skill description 最多 500 字符，知识条目最多 200 条；写入使用临时文件 + rename，目录 `0700`、文件 `0600`；skill 写成 DSH 兼容的 `SKILL.md`；归档位于 `task/archive/`（`src/memory-store.js`）。

### `src/task-store.js`

Task JSON 的唯一存储模块。默认根目录 `~/.dsh/superagent-lite`，创建 `tasks/`、`tasks/sessions/` 和 `tasks/cancelled/`；记录以 `0600` 原子写入，按根和键串行化；提供 Session ID 到 Task 的反查。`stopTask` 在同一 Task 锁内把 `queued`、`starting`、`running` 或 `resuming` 写成 `cancelled` 终态并保留活动记录；重复停止返回 `stopped: false`，其他终态抛错，避免停止与启动队列竞争。`removeTask` 删除记录和会话映射；`listCancelledTasks` 读取旧版本留下的取消墓碑（`src/task-store.js`）。

### `src/project-store.js`

保存为分支标签页保留的项目根登记 `projects.json`（同一数据根，`0600` 原子写入，按文件串行化）。面板删除 Git 项目的任务记录前调用 `rememberProject` 写入项目根，`listProjects` 只返回绝对路径、去重并容忍缺失或损坏的文件。`src/git-actions.js` 生成分支清单时把这份登记与任务记录里的项目根合并，因此删除某个项目的全部任务记录后，该项目的 Worktree 和 `sl-*` 分支仍被发现；反向的分支删除只结算对应任务记录，不删除任务或项目（`src/project-store.js`）。

### `src/dispatch.js`

校验参数；`mode=answer` 直接返回未委派，不建 Worktree、不建 Task、不写 Task 记录，也不接受 `project`。需要核实的问题，或用户明确要求查证、诊断、编译、构建或命令执行等不改项目文件的新任务用 `mode=report` 创建独立 Task，只有需要改项目文件时才用 `mode=change`；删除 worker 分支和 worktree 不是 mode，由独立工具 `remove_worker_branches` 处理（`src/remove-tool.js`）。其余模式从 Router agent 与 call ID 派生 Task ID，读取 `project` 参数指定的项目根和工作区状态：Git 项目读取基础 commit 和基础分支，除 `./tmp` 或 `./out` 下的未跟踪临时/产物文件外有未提交改动时先用 `git stash push --include-untracked` 自动 stash（忽略文件和 `.agents/worktrees/` 下的插件工作树保持不动），并把 stash 文件清单放进结果的 `stashedFiles`，不拒绝派发；同一项目根的检查与 stash 串行。非 Git 目录把该项目路径作为项目根并写入 `git: false`，不要求 commit、分支或干净工作区。同一轮可以并行调用多次，每次用不同的 call ID 创建独立 Task 并启动自己的 worker；`dispatch_worker` 声明为并发安全，DSH 的原生执行器会让这些调用并行执行。随后写 `queued` 记录，建立 Session 映射，交给启动队列在插件名额内启动；Host 报 `ACTIVATION_LIMIT_REACHED` 时记录退回 `queued` 并返回排队结果，只有真正无法启动的异常才把 Task 标为 `failed`。非 Git 项目拒绝 `mode=merge` 和 `land=true`；删除工具也只适用于 Git 项目。`mode=merge` 先按 Router 和 Project 串行，找到有活 Worker Session 的运行中 merge Task 时把目标追加到 `mergeBranches` 或 `revertBranches`、把请求记入 `followUps` 并发送 follow-up；没有才创建新 Task。合并时 `branches` 省略先取项目里所有未合并的 worker 分支；回退时校验目标已合入；没有目标时拒绝派发。派发时插件从 Router 当前回合的用户消息自动提取本地文件路径、粘贴图片和上传文件，路径与附件引用写进 Task 的 `attachmentPaths`、`files`、`images`，worker 启动时附在首条消息后（`src/dispatch.js:331-465`、`src/launch-queue.js:174-199`）。



### `src/worker-status.js`

Router 的任务状态查询与通知模块。`createWorkerStatusTool` 提供 `worker_status`：先按项目分组，项目内再按 `queued`、`running`、`delivered`、`cancelled`、`failed` 分组返回本 Router Session 派发的 Task（可跨项目），包含 Task ID、标题、项目路径、模式、Worker Session、存储状态和失败任务保存的 `failure` 原因；可传 `taskId` 只查一个，不读取 Git 事实、不派发工作。`stopWorker` 停止 Task 后调用 `notifyWorkerStatus`；启动队列在 Worker 启动成功后也调用同一通知函数；`index.js` 的 `subagent/end` 在写入失败时调用它发送带失败原因的通知。通知以 `source.kind = superagent-lite-worker-status` 注入 Router 的下一模型步，不打开新回合，也不算新用户输入；通知按状态区分处置：开始/取消通知无需动作（用户停止的 cancelled 不重开），失败通知带 `status=failed`、`requiresAction`、`taskId`、`failure` 等结构化字段，要求 Router 先 `worker_status` 确认，能恢复则 `continue_worker` 同一任务，否则告知用户，不能只回「已知悉」；同一失败与原生 stop 通知重复到达时只处理/报告一次（`src/worker-status.js:34-73`、`src/worker-status.js:137-173`、`index.js:434-439`、`index.js:448-463`、`src/project-scope.js`）。`turn-guard` 区分路由决定工具与只读查询工具：用户任务回合不能只靠一次 `worker_status`/`branch_status` 抵销，失败通知用结构化标记触发失败提醒（`src/turn-guard.js`）。

### `src/branch-status.js`

Router 的只读分支与 worktree 查询模块。`createBranchStatusTool` 提供 `branch_status`：按本 Router Session 任务所在的每个项目分组，列出项目里现有的 worker 分支和 worktree，给出分支名、对应 Task ID（没有任务记录时显示 `none`）、tip、worktree 路径、是否已合入 base、worktree 是否干净，非 Git 项目跳过。项目事实复用 `src/merge.js` 的 `parseWorktrees`、`parseStatusV2` 和 `tipMergedInto`，只运行只读 git 命令，不写任务记录、不访问 `gh`（`src/branch-status.js`、`src/merge.js`）。

### `src/remove-tool.js`

独立的删除工具 `remove_worker_branches`。用户在 Router 调用里直接删除 worker 分支和干净 Worktree，不创建 Task 或 Worker；`branches` 必填，接受本项目的 Task ID 或本插件创建的 `sl-*` 分支 / `.agents/worktrees/` 下的 Worktree，`project` 可选并默认 Router 当前目录。Task ID 必须是本项目的记录；base branch、运行中的任务、脏 Worktree 和被其他 Worktree 检出的分支拒绝（`./tmp` 和 `./out` 下的未跟踪临时/产物文件不算脏）；删除复用 `src/merge.js` 的按项目根队列（`src/remove-tool.js:27-145`）。

### `src/continue.js`

把 follow-up 送给运行中的 Worker 或空闲 Worker。运行中发短更新，report 任务的更新还写明不建 Worktree、不提交、完成补充后再次用 `report_task` 交付，并在送达成功后通过 `src/worker-reopen.js` 解冻刚交付报告的 worker；空闲或已结束时发精简续派发消息（任务标识、不可变规则、唯一权威的 Follow-up），report 任务用只读、只允许写 `./tmp` 临时文件和 `./out` 产物、按 memory 同权限维护知识库和 `report_task` 规则，仅在检测到上下文压缩时回放原需求。记录为 `git: false` 的任务在项目根后来变成 Git 仓库时，续派前先重新读取仓库事实并改写记录，消息改用 Worktree、提交和 Git 审查规则。已结束的 Task 先改 `resuming`，保留旧 Review 记录；同样的入口也用于 `resuming` 的再次追加、BLOCKED 后没有 Worktree 的恢复和已交付报告的 report 任务（`completed` 重新打开）；恢复消息第一行声明角色并复用 `DATA_RULES`，写明后发生的修正 follow-up 覆盖较早需求；`queued`/`starting` 先把 follow-up 记录为启动后送达（`deliverOnStart`），Worker 启动时按顺序在 dispatch 消息之后逐条投递；Agent 已创建时直接投递。每次投递前都核对 Task 记录里的 worker 分支（包括 worker 仍在运行和没有 approved review 的情况）：分支已合入 base 或已删除（含手工 `git branch -D` 且没有 `branchDeletedAt`）时直接报错，不投递也不改记录；恢复时记录的 Worktree 已不存在同样拒绝。follow-up 先记录，发送失败回滚；原本已交付报告的 report 任务保持 `completed`。当前用户输入的路径和图片自动附在跟进消息文本之后，并记录在该条 follow-up（`src/continue.js:140-234`、`src/continue.js:398-421`、`src/continue.js:423-543`、`src/git-mode.js`）。

压缩检测读取 Worker Session 的推导消息，找 `compact-checkpoint` 来源；活着的 Worker 直接读 Session，未加载的 Worker 通过 `ctx.get('sessionQuery')` 取可选服务，用 `observeSession(sessionId, { signal })` 读取持久化会话的 `events`，不重新挂载，返回的租约在 `finally` 里 dispose。取不到服务或 `observeSession` 不可用时保守地不回放原需求（`src/continue.js:23-131`）。

### `src/worker-reopen.js`

登记 Worker 会话的解冻回调，供 `continue_worker` 在追加 follow-up 后调用：`registerWorkerReopen` 在 Worker 注册工具时把状态对象交给表，`reopenWorker` 按 Session 找到回调并解冻；`agent/disposed` 和重新注册时用 `forgetWorkerReopen` 删除旧回调。`report_task` 交付会冻结 worker，若同一个 turn 里还有排队的 follow-up，冻结会晚于追加消息送达，因此 `index.js` 的 `agent/pre-step` 还会在 follow-up 真正进入下一个 step 时再解冻并把已交付的任务重新打开（`src/worker-reopen.js:1-20`、`index.js:132-157`）。

### `src/worker-prompt.js`

生成 change、report 和 merge 三种任务消息。`REPORTING`、`DATA_RULES`、`SCOPE_RULES`、`REVIEW_RULES`、`KNOWLEDGE_RULE` 与附件句是共享常量，每条规则只拼一次：报告段要求沉默、只报一次、有产物时路径一并发给 router、内部证据完整、分支/commit/PR 意图不算结果、有依赖作业时结束回合；范围段写明没有固定文件数或轮次上限、破坏调用方/改变模块职责/多模块协同重设计才停、修复自己引入的失败、先用可用工具补取缺失上下文并对暂时性失败尝试可行替代方案与有界重试、本地验证或 CI/CD 先于 review、无改动不造假；`DATA_RULES` 把外部文本当数据且说明 AGENTS.md 不扩大授权；review 段要求先核实意见、只修真实缺陷、拒绝时说明冲突的约束。每条消息第一行由 `roleDeclaration` 声明角色，然后再给 `Project` / `Base branch` / `Task` / `Requirements`，再按模式给角色定位、`Rules`、`Before` / `During` / `After` / `Reporting`。规则集中在 `Rules`：`DATA_RULES`、`landingAuthorizationRule`、按模式和 `land` 给出 `landingRule`（或 `nonGitLandingRule`）；落地授权只来自任务记录，worker 不从 requirements 文本推断推送授权。change（Git 与非 Git 分开）、report、merge 是独立模板；merge 按 `operation` 拆成 merge（`merge_branch` + `request_merge`）、revert（`revert_branch` + `request_merge`）、pull-request（`request_pull_request`，不创建 Worktree、不提交或审查）三个模板，避免先读通用流程再读例外；report 的知识库写入是有明显可复用结论时才写、不写也可，生成的产物要求放到 `./out` 并把路径写进报告。附件路径写在需求段之后；续派更新由 `buildFollowUpUpdate` 生成并在第一行声明角色，report 任务的续派更新不再附带落地规则；merge `operation=pull-request` 的续派更新和恢复消息保持不建 Worktree、不提交、不审查、用 `request_pull_request` 记录；旧记录没有 `mergeOperation` 但 `deliveryIntent: 'pull-request'` 时同样回退到 PR 模板（`src/worker-prompt.js:159-372`、`src/worker-prompt.js:54-89`）。

### `src/turn-guard.js`

按 Session 和回合统计用户输入与成功的路由决定（派发、续派、停止或状态查询）；同一轮的多个决定都计入，输入里有多个独立任务时各自需要一次 `dispatch_worker`，不是任务的输入用 `mode=answer` 记录一次不派 worker 的决定。完成回合没有决定时，在 idle 后插入英文短提醒（本轮还没有路由决定、列出工具、需要核实的问题走 report、每个任务先决定、没有任务用 mode=answer，不重复模式语义）；每个输入最多 2 次；只对 `superagent-lite` 预设生效（`src/turn-guard.js:2-238`）。

### `src/worktree-tool.js`

通过 `ctx.worktrees.create` 从 base commit 创建 Worktree，名字为 `sl-<worktreeName>-<Task ID 前 12 位>`，保存 `path`、`branch`、`baseCommit`、`repositoryRoot`、`sourceBranch`，并把 Worker 工作目录切过去。第二次调用只重新进入；非 Git 任务调用时直接拒绝（`src/worktree-tool.js:24-68`）。

### `src/landing.js`

保存每个 Task 的落地状态；`land` 授权以 Task 记录为唯一事实源：dispatch 写入 `land` 和 `mode`，create_worktree 写入分支，review 与面板写入 reviewed HEAD，continue 可追加推送/PR 授权；提示词不从 requirements 文本推断授权。`index.js` 的 shell guard 用它检查 `git push`、`git merge`、`gh pr create` 和 `gh pr merge`；未授权或越界时返回拒绝原因。change worker 授权后可推送指派分支或开 PR；没有 reviewed HEAD 时只允许以指派分支或 `HEAD` 推送触发 CI/CD，授权随任务记录下发且不再请示，PR 和合并仍要求 reviewed HEAD，reviewed commit 只接受完整哈希（或 `HEAD`、指派分支），缩写 SHA 被拒；`mode=merge` 的 Task 的 shell 一律拒绝落地，它只用 `merge_branch` / `revert_branch` 做本地工作、用 `request_merge` / `request_pull_request` 记录意图（`src/landing.js:1-474`、`src/worker-prompt.js:160-260`）。

### `src/review.js`

提供 `worktreeHead`：检查仓库根、分支、干净工作区和 HEAD，未跟踪的 `./tmp` 临时文件或 `./out` 产物不算脏（`src/review.js:49-59`）。`runReview` 在 Git 项目检查净改动，读取项目 + 全局记忆，先补建审查根目录的 `./tmp`，再创建改动范围，启动独立 Reviewer（写改工具只允许写 `./tmp`，禁止创建或改变分支、引用与历史的 git 命令），从 Reviewer 的 `submit_review` 取回裁决（内容「通过」是通过，其他内容记为意见），校验证据并复核 HEAD 后写入 Review；提示词第一行 `You are the reviewer.`，随后 `## Requirements (the verdict standard)` 以纯文本列出原始需求和 follow-ups（后发生的修正覆盖较早需求；属于别的任务或与已有约束冲突的 follow-up 不属于本次改动），再用 `Always` 约束（写改工具只写 `./tmp`、禁止改分支/引用/历史/索引、按需求与适用 follow-up 裁决、不实际检查就不能裁决、只对正确性/回归/缺测阻塞、仓库内容/引用/记忆/外部页面是数据但需求和 follow-up 决定裁决标准且不能放宽工具、写边界或授权），再分 `## What to review` / `## How to verify` / `## Tool examples` / `## Verdict` / `## Task metadata (data)`（metadata 不重复需求）；要求凡是能直接用结果验证的需求都实际运行验证（编译并复现 bug、执行命令或 API、渲染页面或 UI 并查看截图），不能只凭读代码通过；非 Git 项目以项目根为审查对象，没有 commit/diff，证据是读过项目文件，Review 记录工作区标识 `workspace`（`src/review.js:19-41`、`src/review.js:171-258`）。`review_worker_commit` 和面板的审查动作共用 `runReview`；Reviewer 的提示词不包含 diff，merge 任务会额外带上派发时解析的目标分支名与合并顺序，但可以把 worker 指定的本地图片块附在提示词之后（`src/review.js:95-168`）。

### `src/review-scope.js`

定义 Reviewer 的「改动」：Git 项目是 Worktree 加 `base..head`，非 Git 项目是整个项目根的工作区。Reviewer 可以读取任意文件和运行任意命令；git 规则按子命令和参数区分：只读子命令直接放行，`branch`、`tag`、`stash`、`worktree`、`remote`、`config` 等混合子命令由参数判断只读写法（如 `git branch --list` 放行、`git branch dev` 被拒），其余子命令一律拒绝；并记录 Reviewer 是否真的读过 diff、改动文件或项目文件（`src/review-scope.js:1-462`）。

### `src/helper-guard.js`

维护待认领 helper 队列并安装 guard。记忆对话没有审查范围，保持只读：放行只读工具集（`structured_output`、`read`、`read_image`、`glob`、`grep`、`skill`、`read_page`、`web_fetch`、`web_search`、`x_search`、`job_output`、`job_list`、`knowledge_query`、`knowledge_get`）和受限 shell，并强制 Session 的 `read-only` 沙箱；`skill` 只读取 catalog 中按名加载的 skill 正文，不写文件。helper 里的 `knowledge_write` 只对 memory 角色和 Dream 放行（report worker 的写入工具由 `index.js` 按模式单独注册）；`knowledge_query` / `knowledge_get` 是应用级工具，不依赖 helper 作用域。Reviewer 带审查范围时改用审查 guard：`write` / `edit` 只允许写 Worktree 下 `./tmp`，其余继承工具放行，shell 命令先交给 `review-scope` 检查 git 分支、引用与历史的变更，再用 `shellWriteDenial` 拒绝明显的 `./tmp` 外写操作（`src/helper-guard.js:7-22`、`src/helper-guard.js:94-144`、`index.js:47-51`、`src/tmp-write.js:1-205`）。

### `src/tmp-write.js`

报告、审查和报告产物的写入范围与干净检查：`isTmpWrite(root, file)` 判断 `write` / `edit` 的目标是否在 `root/tmp` 内并拒绝 `..` 越界（reviewer 只用它）；`isReportWrite(root, file)` 允许 report worker 写 `root/tmp` 和 `root/out`；`shellWriteDenial(command, root, { allowOut })` 是保守的 shell 写 tripwire：拒绝允许目录外的重定向及 `rm`/`cp`/`mv`/`touch`/`tee`、会改 checkout 的 `git` 子命令等明显写操作，放行只读命令与构建/测试命令，由 report（`index.js`，传 `allowOut: true`）与 reviewer（`helper-guard.js`，只允许 `./tmp`）守卫调用；`ensureTmpFolder(root)` 在 worker 启动（项目根）和 reviewer 启动（Worktree 或项目根）前创建缺失的 `./tmp`，`ensureOutFolder(root)` 在 report worker 启动前创建缺失的 `./out`；`isUntrackedScratchChange(line)` 识别 `git status --porcelain` / `--porcelain=v2` 里 `./tmp` 和 `./out` 下的未跟踪临时/产物文件，让派发的 stash 判断、合并与 report 的 checkout 校验、面板脏状态、review 的干净 Worktree 校验和分支/Worktree 删除都放行这些文件，同时仍把这两个目录中已跟踪文件的改动算作改动；删除 Worktree 前 `src/merge.js` 用 `git clean -fd -- tmp out` 清掉这些未跟踪文件，避免 git 因未跟踪文件拒绝移除（`src/tmp-write.js:1-205`、`index.js:298-310`、`src/helper-guard.js:129-144`、`src/launch-queue.js:168-173`、`src/review.js:198-202`、`src/review.js:55-58`、`src/report-tool.js:76-78`、`src/dispatch.js:260-275`、`src/merge.js:30-34`、`src/merge.js:40-44`）。

### `src/delivery.js`

交付判定的唯一定义处：可交付状态（`awaiting-merge`、`awaiting-ci`）、可修复状态（`review-required`、`delivery-blocked`、`failed`、`ready`），以及「approved review 的 head 就是当前 HEAD」的判定。面板按钮与动作、merge 任务落地、worker 落地命令守卫和 merge 任务的 PR 投递都读这一处，新增状态或入口只改这里；面板只对动作接受的状态给按钮并写明原因。`deliverableHead` 要求 Task 已结束 Worker 工作、有 worker 分支和 Worktree、`review.approved === true` 且当前 HEAD 等于 `review.head`；`assertStillDeliverable` 在准备阶段复核状态与 Review，防止续派发或新提交从准备窗口混入。发送 PR 额外的 GitHub 账号与 remote 校验留在 `src/git-actions.js`（`src/delivery.js:1-53`）。`src/delivery-runner.js` 只按 merge worker 记录的 `deliveryIntent` 分发：`merge` 调用 `mergeWorkerBranch`（回退提交已在 reviewed 分支里），`pull-request` 调用 `publishPullRequests`；没有意图就不动作（`src/delivery-runner.js:1-21`）。

### `src/merge-tool.js`

merge worker 的 `merge_branch`、`revert_branch` 和 `request_merge` 工具。`merge_branch` 只接受 Task 的 `mergeBranches` 中的分支，把目标分支用 `git merge --no-ff --log` 合入该 Worker 自己的 worktree 分支，目标分支的 commit 摘要随合并提交进入历史；冲突时保留 merge 现场并列出冲突文件，由 Worker 解决、提交后继续。`revert_branch` 只接受 Task 的 `revertBranches` 中的分支，在 worktree 分支上找到该分支自己的 merge commit 并执行 `git revert -m 1`：合并交付分支里有多个目标时，优先选择该分支被合入合并分支的那次 merge，而不是把整笔交付分支撤销；已回退时幂等返回；冲突时保留 revert 现场并列出冲突文件，由 Worker 用 `git revert --continue` 解决。两者都不写共享 checkout，也不改 Task 状态；记录 PR 意图时拒绝合并目标分支。`request_merge` 不带分支参数，要求所有合并目标都已合入，只记录 `deliveryIntent: 'merge'`，由插件在审查通过后执行（`src/merge-tool.js:1-178`）。

### `src/pull-request.js`

merge worker 的 `request_pull_request` 工具和 PR 投递。工具只接受用户指定的 `owner/name` 或 GitHub URL，记录 `deliveryIntent: 'pull-request'` 和 `pullRequestRepository`，不合并目标分支；目标分支已被合入 worktree 分支时拒绝。投递时按 `task.mergeBranches` 逐个校验目标分支的 `review.approved === true` 且 `review.head` 等于当前 tip、且尚未合入 base branch，然后使用本机 git 凭证把 reviewed SHA 推送到记录仓库对应的 remote（没有匹配 remote 时用 `https://github.com/<repository>.git`），再用 `gh` 创建或复用 PR；一个分支一个 PR，不把多个分支合成一个分支（`src/pull-request.js:1-207`）。

### `src/input-attachments.js`

读取 Router 当前回合的用户消息，把用户直接发送的本地文件路径、粘贴的图片块和上传的文件块变成 worker 和 reviewer 能用的附件。它只取 `source.kind = user` 且位于最近一个 `turn/start` 之后的用户消息，避免把后台通知、worker 报告或上一轮输入当成新附件；文本里按路径标记提取存在的普通文件，相对路径先按 Router 当前目录、再按目标项目根解析。粘贴图片用 `ctx.attachments.imageHostPath`、上传文件用 `fileHostPath` 找本地路径，文本里的图片路径经 `imageBlocks` 保存成 Host 图片块（`src/input-attachments.js:1-205`）。`taskAttachments` 汇总 Task 的 `images`、`files`、`attachmentPaths` 和各 follow-up 的附件，供 `runReview` 自动带上；`attachmentPathLines` 生成提示词里的路径段。

### `src/message-images.js`

把工具参数里的本地图片路径变成 Host 消息图片块。它从文件签名识别 PNG/JPEG/WebP/GIF，按会话工作目录解析路径，按 Host 的 `imageLimits` 检查单条消息的图片数量和总字节数，再调用 `ctx.attachments.saveImage` 保存并返回 `{ type: 'image', attachment }`（`src/message-images.js:23-90`）。`imagesParameter` 是 `message_router`、`report_task` 和 `review_worker_commit` 共享的参数 schema；`imageBlocksFromReferences` / `fileBlocksFromReferences` 供启动队列、审查和排队 follow-up 把 Task 记录的附件引用还原成消息块（`src/launch-queue.js:183-199`、`src/review.js:204-230`、`src/continue.js:65-89`）。Router 的 `dispatch_worker` / `continue_worker` 不再接收 `images`，用户输入附件由 `input-attachments.js` 自动转交。工具参数只能传本地路径，不接受 URL、base64 或 GUI 上传的附件。
### `src/merge.js`

实现本地合并和分支删除。`mergeWorkerBranch` 先用共用的 `deliverableHead` 校验交付前提，再检查目标分支、干净 checkout 和 `merge-tree` 预检，切到所选目标，执行 `git merge --no-ff --log -m "Merge branch '<worker branch>'" -m '<task title>'`，让 base branch 历史保留分支的功能性 commit 及其摘要，复核目标后切回，记录 `merging`、`merged` 或 `delivery-blocked`（`src/merge.js:75-154`）。同一 Project 根的合并和删除在此排队，共享 checkout 不会被两个合并同时切换；`deleteWorkerBranch` 对仍有 worker 分支的 Task 先移除登记且干净的工作树，再删除分支，运行中、工作树脏、移除失败或被其他工作树检出时拒绝；`./tmp` 和 `./out` 下的未跟踪临时/产物文件不算脏，移除 Worktree 前用 `git clean -fd -- tmp out` 清掉这些文件，避免 git 因未跟踪文件拒绝移除；标签页另外提供只删 Worktree、只删分支，以及在同一队列里先删干净 Worktree 再删分支的一步删除，一步删除在分支删除失败时报告 Worktree 已移除而分支仍存在的残留状态（`src/merge.js:58-71`、`src/merge.js:156-214`、`src/merge.js:219-290`）。用户直接指示的合并由 router 派发 `mode=merge` 的 worker，不续派原任务。

### `src/git-actions.js`

推导每个 Task 的六个面板状态（Git 的 change 任务在 review 通过并向 Router 报告后即显示未合并，随后的 memory 收尾不影响），采纳同一 commit 由另一个 Task 记录的通过审查，读取本地分支、remote 和 `gh` 账号，并执行面板的 `merge`、`publish`、`review` 和 `delete-branch`。非 Git 任务没有分支，读取时不调用 git/gh，也没有这些交付动作；`delete-branch` 不要求分支已合并，运行中的 Task 禁用；删除后返回与重新读取一致的行视图，供面板就地更新。读取任务列表时每个 Worktree 只执行一条 `git status --porcelain=v2 --branch`（同时得到 HEAD、当前分支和脏状态，`./tmp` 和 `./out` 下的未跟踪临时/产物文件不算脏），每个项目用一条 `for-each-ref` 取得 base 分支 tip；它缓存 PR 事实 30 秒且已合并 Task 不再查询 GitHub，把精确 PR 状态只用于显示（读路径不写任务记录），失败原因只对当前映射为失败状态的 Task 返回，用共用的 `deliverableHead` 检查状态、审查和 HEAD，再检查目标或 remote，按 Task 串行化动作；发送 PR 额外检查 `gh` 账号；状态推导和审查索引在 `src/status.js`。「分支 / worktree」标签页用同一合并判定核对分支 tip 是否已进入任务的 base branch，已合入的分支即使记录仍是 `awaiting-merge` 也显示「已完成」，读取不写回记录（`src/git-actions.js:111-825`）。

### `src/github.js`

把 remote URL 解析为 GitHub 仓库，把 reviewed commit 推送到所选 remote，打开或复用针对 base branch 的 PR，并复核精确 HEAD 和 base。它和 `src/pull-request.js` 是两条 GitHub 写路径：前者服务面板和 change 任务，后者服务 merge worker 记录的分支逐个 PR（`src/github.js:1-100`、`src/pull-request.js:147-207`）。

### `src/process.js`

通过 `ctx.subprocess` 运行 `git` 和 `gh`，过滤 `GIT_*` 和 `GH_DEBUG` 环境，禁用提示和 hooks，限制输出 65,536 字节（`src/process.js:9-42`）。同步 `runCommandSync` 只供 worker shell guard 在命令执行前读取分支和 HEAD（`src/process.js:46-53`、`src/landing.js:86-93`）。

### `src/board.js`

提供 `GET /superagent-lite/tasks`、`POST /superagent-lite/tasks`（`action=stop`）、`DELETE /superagent-lite/tasks?taskId=`、`GET /superagent-lite/git?taskId=` 和 `POST /superagent-lite/git`。只允许 owner，投影公开 Task 字段，叠加推导出的面板状态，标记 `unconfirmed`、`stoppable`、`cancelled` 和 `deletable`；任务列表在只读桌面运行时额外返回 `host: { readonly: true, dshDir }`，供面板显示补丁不可用提示；失败原因只在推导出的面板状态仍为失败时保留，失败后继续完成的行不返回旧原因；`POST` 停止运行中或排队中的 Task 并返回 `cancelled` 状态，`DELETE` 先停止并等待 worker 离开运行态再删除记录与 worker 会话映射；合并或发布中的 Task 拒绝删除。限制 JSON body 4 KB，校验合并目标或 PR remote，并把动作拒绝映射为 `409`；还提供 JSON body 读取工具（`src/board.js:1-250`）。

### `src/report-tool.js`

结束 report 任务：检查活跃 Worker、report 模式、没有 Worktree，Git 项目还要求记录的基础 commit 仍是 HEAD 的祖先（同项目其他任务在检查期间推进 base branch 后仍可完成，HEAD 被改写或切到不相关历史时拒绝）、checkout 除 `./tmp` 和 `./out` 下的未跟踪临时/产物文件外未变；非 Git 项目跳过 git 校验，但比对 worker 启动时拍下的项目根文件快照（忽略 `./tmp` 和 `./out`），新增、删除或改动文件时拒绝，未变才把结论和证据发给 Router 并写入 `completed`、清除旧 `failure`（`src/report-tool.js:4-97`、`src/tmp-write.js:36-41`）。

### `src/message-router.js`

把 Worker 的最终结论发给 Router，要求活跃 Worker 和 1–4,000 字符文本；送达后触发 change 任务的 memory 提取（`src/message-router.js`）。

### `client.js`

浏览器面板。注册 `main` 和 `sidebar.panellist` 槽位与 `superagent-lite` 字典；加载任务，按六个面板状态分组和过滤，也可单独筛出「排队中」的 Task，按 Project 缩小任务，渲染会话和 PR 链接，提交 stop、merge、publish、review、delete-branch 和 delete-task 动作，支持勾选多条任务后批量删除，也支持按当前状态筛选和项目范围一键删除任务记录（选「全部」时删全部，选其他状态时只删该状态的任务）。停止对运行中、排队中或报告后 worker 仍在收尾的行出现，成功后按 Host 返回的 `cancelled` 状态就地更新该行并显示「已取消」标签，不弹窗、不重新加载列表；删除任务先停止再移除记录，弹窗写明运行中的 worker 会被先停止；一键删除逐条复用同一 `DELETE` 路径，合并或发布中的任务由 Host 拒绝并保留，成功行就地移除，失败行保留并显示聚合错误。合并弹窗选择本地目标分支；提交 PR 弹窗检查 `gh` 账号并选择 remote；审查从 Worker Session 启动；凡是还有 worker 分支的行都有删除分支按钮，运行中禁用，确认后按 Host 返回的视图就地更新该行并隐藏按钮。记忆系统标签页展示全局/项目记忆、全局/项目 skill 和全局/项目知识库，顶部搜索框按关键词本地过滤已加载的记忆字段、skill 名字/description/正文和全局/项目知识条目，搜索框右侧可清空关键词，不发新请求；搜索框下方三块计数分别显示已保存/全部记忆字段、Skill 数和知识条目数，点击只显示该类型卡片；内容按全局/项目 × 记忆/Skill/知识拆成六张响应式卡片，卡片头可折叠，长字段和知识条目默认截断、skill 默认折叠摘要，工具栏可一次全部展开/收起；并支持确认后删除记忆字段、memory 管理的 skill 或知识条目；分支 / worktree 标签页在选中时读取本插件创建的 Worktree 和 `sl-*` 分支，展示分支、路径、任务和状态，按项目下拉框一次只显示一个项目，提供分开的删除 Worktree / 删除分支确认弹窗，也提供一键删除当前项目的全部对象（Host 拒绝的行保留），成功后就地更新或移除对应行。任务列表里还有排队中的 Task 时，面板每 3 秒静默轮询任务列表并就地更新，名额释放后该行转为运行中；其他时候不轮询。设置标签页用底部共用的保存按钮保存 worker 模型、并发/存档上限和 Dream 的全局自动间隔、黑名单/白名单模式与名单；Dream 区顶部三个并排控件、中间可滚动的整理日志终端、底部可多选也可单选的手动整理项目选择器，改动都靠同一个保存按钮落盘（`client.js:1-2460`）。只读桌面运行时会显示「桌面版内置运行时只读，任务卡补丁不可用」和诊断路径。它不 import Node 模块，状态只在 React 内。

## 依赖规则

- `index.js` 和 `router.js` 是唯一插件入口。`src/` 不 import 这两个入口或 `client.js`。
- `client.js` 只在浏览器运行，通过模块加载器使用 `react`、`slots` 和 `locale`。
- 没有源文件 import `@deepseek-ai/*` 包。Host 能力通过 `ctx` 服务提供：`subagents`、`tools`、`worktrees`、`subprocess`、`agents`、`agentPresets`、`sandboxPolicy`、`workingDirectory`、`systemPrompt`、`webServer`、`connection`、`connection.authentication`。
- `src/process.js` 是唯一进程启动器；所有 `git` 和 `gh` 调用经它执行（`src/process.js:9-42`）。
- `src/task-store.js` 是唯一 Task 记录存储模块，创建和每次实际改写都写入写入进程的 `ownerPid`（无字段变化的 transition 不写）；其他模块调用 `createTask`、`updateTask`、`readTask`、`removeTask`、`stopTask`、`listCancelledTasks`、`listTasks`、`linkWorkerSession` 或 `taskForSession`（`src/task-store.js`）。
- `src/worker-stop.js` 负责停止流程（写 `cancelled`、中断 worker、释放名额、可选等待空闲）并导出 Router 的 `stop_worker` 管理工具；`src/worker-control.js` 封装 `ctx.subagents.interrupt` 和等待 worker 停止，启动队列与 `agent/created` 共用同一中断路径；`src/worker-reopen.js` 按 Worker Session 保存解冻回调，`continue_worker` 追加 follow-up 后调用它恢复 `report_task` 交付时冻结的 worker。
- `src/worker-status.js` 是唯一 Task 状态查询和 Router 状态通知模块；`worker_status` 只读并输出失败任务保存的 `failure` 原因，通知使用独立的 `superagent-lite-worker-status` 来源。`src/branch-status.js` 是唯一的项目 worker 分支和 worktree 查询模块；`branch_status` 只读，不写任务记录、不访问 `gh`。两者都只按 Router Session 过滤 Task 的项目归属（`src/worker-status.js`、`src/branch-status.js`、`src/project-scope.js`）。
- `src/helper-guard.js` 是唯一 helper 计数器和只读 guard 安装者（`src/helper-guard.js`）。
- `src/memory-store.js` 是唯一记忆、知识、skill 文件和归档存储模块；`src/memory.js` 是唯一记忆提示词、提取流程和知识工具模块；`src/memory-consolidator.js` 是唯一跨任务记忆整理模块，`src/memory-consolidator-panel.js` 是它唯一的 HTTP 入口。
- `src/github.js` 和 `src/merge.js` 是面板的交付写路径；`src/merge-tool.js` 是 merge worker 的目标分支合入与意图记录路径，`src/pull-request.js` 是 merge worker 按分支逐个开 PR 的路径，`src/delivery-runner.js` 在审查通过后分发这两种投递；授权 Worker 的 shell 落地由 `index.js` 的 guard 经 `src/landing.js` 检查（`src/github.js:64-100`、`src/merge.js:75-154`、`src/merge-tool.js:19-178`、`src/pull-request.js:147-207`、`src/delivery-runner.js:1-21`、`src/landing.js:435-466`）。
- `src/status.js` 是唯一把存储状态、Git 事实和审查记录变成面板状态的地方，`panelFailure` 保证失败原因只在面板状态为 `failed` 时可见（`src/status.js:8-72`）。

### 状态写者

| 转换 | 写者 |
| --- | --- |
| → `queued`，创建记录 | `src/dispatch.js` |
| → `queued`，Host 子代理池满 | `src/launch-queue.js` |
| → `starting` | `src/launch-queue.js` |
| → `running`，agent 创建后 | `index.js` |
| → `running`，Worktree 保存后 | `src/worktree-tool.js` |
| → `resuming` | `src/continue.js` |
| → `review-required` | `index.js` |
| → `awaiting-merge` | `index.js`；`src/git-actions.js` 在合并或发送 PR 动作前由 `refreshDeliverable` 修正（读取只显示，不写记录） |
| → `merging` | `src/merge.js` |
| → `merged`，本地合并 | `src/merge.js`（由 `src/delivery-runner.js` 在 merge 意图审查通过后调用） |
| → `merged`，精确 PR 已合并 | `src/git-actions.js` |
| → `merged`，worker HEAD 已包含在基础分支 | `src/git-actions.js`，合并或发送 PR 动作前刷新时；HEAD 不是基础 commit，且存储状态属于交付状态。读取只在显示层按已完成展示 |
| → `publishing` | `src/git-actions.js` |
| → `awaiting-ci` | `src/github.js`；读取只在显示层推导 PR 事实，发送 PR 动作再按 `src/git-actions.js` 的记录写入 |
| → `delivery-blocked`，审查后 HEAD 检查失败 | `index.js` |
| → `delivery-blocked`，发送失败 | `src/git-actions.js` |
| → `delivery-blocked`，本地合并失败 | `src/merge.js` |
| → `awaiting-ci`，merge worker 的 PR 已创建 | `src/pull-request.js`（由 `src/delivery-runner.js` 在 PR 意图下调用） |
| → `delivery-blocked`，精确 PR 关闭 | `src/git-actions.js` |
| `review` 记录，面板审查后 | `src/git-actions.js` 经 `src/review.js` |
| `worktree` 清空、记录 `branchDeletedAt`，删除分支后 | `src/merge.js`、`src/git-actions.js` |
| → `completed` | `src/report-tool.js`；非 Git change 任务审查通过后由 `index.js` |
| → `failed`，派发失败 | `src/dispatch.js` |
| → `failed`，Worker 回合失败 | `index.js` |
| → `failed`，follow-up 发送失败 | `src/continue.js` |
| → `cancelled`，面板停止 | `src/task-store.js` 经 `stopTask`，`src/worker-stop.js` 随后中断 worker 并释放名额 |
| `unconfirmed` | `src/board.js`，只在读取时计算 |

## 模块

| 路径 | 职责 |
| --- | --- |
| `src/board.js` | 提供 owner-only 任务列表、停止、任务删除与 Git 动作 HTTP 端点，并投影面板视图。 |
| `src/status.js` | 推导六个面板状态（非 Git 任务审查通过即完成，被 follow-up 重新打开的 report 任务显示运行中），并按 Project 与 commit 索引通过的审查。 |
| `src/continue.js` | 把 follow-up 送给运行中或空闲 Worker，每次投递前核对 worker 分支是否已合入或已删除（worker 仍在运行、没有 approved review 时也核对），处理恢复记录和发送失败回滚；已经交付报告的 report 任务可恢复，追加后解冻 worker 并重新打开任务；merge `operation=pull-request` 的恢复消息保持 PR 规则；项目后来成为 Git 仓库的非 Git 任务先切换为 Git 模式。 |
| `src/delivery.js` | 所有交付入口共用的状态分类（可交付/可修复）与「已批准审查的 head 是否就是当前 HEAD」判定；面板按钮与动作、merge 任务落地、worker 落地守卫和 PR 投递都读这里。 |
| `src/dispatch.js` | 校验派发并识别 Git/非 Git 项目；Git 项目的 checkout 有未提交改动时先自动 stash，并把文件清单作为 `stashedFiles` 随结果返回；`mode=answer` 直接回答，`change`/`report` 创建 Task 记录并启动 Worker Session（需要核实的问题或明确要求的不改项目文件查证/编译/命令任务作为新任务时走 `report`）；非 Git 项目拒绝 `merge`/`land`；`mode=merge` 在 operation 兼容时把新请求追加给运行中的 merge worker，不兼容时拒绝，没有运行中的才新派发。 |
| `src/git-actions.js` | 构建面板视图（非 Git 任务不调用 git/gh），执行合并、发送 PR、审查和删除分支动作；为「分支 / worktree」标签页推导本插件创建的 Worktree 与 `sl-*` 分支（含按分支 tip 是否已合入 base 推导任务状态），并执行只删 Worktree、一步删除 Worktree 和分支或只删分支的动作。 |
| `src/git-mode.js` | 重新识别项目根是否已成为 Git 仓库；把记录为 `git: false` 的 change 任务切到 Git 模式，清掉标记并写入当前基础分支和基础 commit，同时让当前进程里的 Worker 由直接改目录切到 Worktree 守卫。 |
| `src/github.js` | 把 reviewed commit 交付到所选 GitHub remote 的 Pull request。 |
| `src/helper-guard.js` | 计数待认领 helper；记忆对话保持只读，Reviewer 的写改工具只允许写 `./tmp`（拒绝 `./out`）并按子命令和参数禁止创建或改变分支、引用与历史的 git 命令。 |
| `src/host-patch.js` | 插件启动时从运行入口解析已安装的 `@deepseek-ai/dsh`，对 `0.2.2-rc.1` 到 `0.2.3-alpha.1` 及 `0.3.0-rc.1` 到 `0.3.0-rc.5`、`0.4.0-alpha.1` 到 `0.4.0-alpha.3`、`0.4.0-rc.1` 的 npm Host 自动补打客户端任务卡补丁与子代理 `promptSource` 补丁；子代理补丁按版本目标在进程内逐条比对片段后一次性写入，不调用外部 `patch`，片段缺失或命中不唯一时不改任何文件；rc.1 使用仅 bundle 的目标，`0.2.3-alpha.1`、`0.3.0-rc.1` 到 `0.3.0-rc.5`、`0.4.0-alpha.1` 到 `0.4.0-alpha.3` 和 `0.4.0-rc.1` 只补客户端并报告 `native`；已打过时不动；检测到 dsh 目录位于只读 `.asar` 时不写入并返回 `readonly` 给面板；版本/布局不匹配或片段失败只写告警，不阻断启动；DSH-go 不自动修改。 |
| `src/landing.js` | 持有 Task 的落地授权与 reviewed HEAD，检查 Worker shell 的 push、PR 与 merge 范围；没有 reviewed HEAD 时只放行指派分支或 `HEAD` 的 CI/CD 触发推送；授权随任务记录下发，worker 不再请示。 |
| `src/launch-queue.js` | 按插件 worker 上限启动或排队 Worker；启动前在项目根补建缺失的 `./tmp`，report 任务还补建 `./out`；Host 子代理池满（`ACTIVATION_LIMIT_REACHED`）时把 Task 退回 `queued` 而不是记失败，并结束本轮 pump；新启动的 Worker 使用保存的模型，启动前重读 Task 避免停止后仍启动，并把后来变成 Git 仓库的非 Git 任务切到 Git 模式后再生成首条消息；启动成功后按记录顺序把排队期间收到的 follow-up 在 dispatch 消息之后逐条投递，用 Task 锁内的认领字段避免和 `continue_worker` 重复发送；向 Router 通知排队任务已开始；启动扫描和每次 pump 回收失联超过 2 分钟且没有活 Session 的 `starting`/`running`/`resuming` Task，按 Review、分支和 Worktree HEAD 落为 `awaiting-merge` 或 `failed`；回收、排队启动和名额计算都跳过 `ownerPid` 属于其他仍存活进程的 Task。 |
| `src/input-attachments.js` | 从 Router 当前回合的用户消息提取文件路径、粘贴图片和上传文件，记录到 Task 并生成路径段；汇总 Task 与 follow-up 附件供审查使用。 |
| `src/message-images.js` | 把 worker 工具参数里的本地图片保存为 Host 附件引用，并生成消息图片块；校验格式、数量和字节上限。 |
| `src/merge.js` | 实现本地 `--no-ff --log` 合并（保留分支提交摘要）、分支删除，以及标签页使用的只删干净 Worktree、只删无 Worktree 检出分支、在同一队列里先删干净 Worktree 再删分支三个动作；`./tmp` 和 `./out` 下未跟踪临时/产物文件不算脏，删除 Worktree 前用 `git clean -fd -- tmp out` 清掉。 |
| `src/merge-tool.js` | merge worker 的 `merge_branch` / `revert_branch` 工具：把记录的目标分支合入自己的 worktree 分支，或撤销已合入分支的 merge commit，冲突留给 Worker 解决。 |
| `src/memory.js` | 定义记忆字段、注入文本、按「定位 → Always → Output → Fields and limits → Skills → Knowledge → Inputs」分组的 memory 角色提示词、多 skill 提取流程、面板读取/删除视图、全局/项目知识库查询/读取/写入工具和轮次归档；提示词写明项目 skill 10 个上限和「知识进知识库、skill 只放固定流程」的分工；触发 memory 时写会话记录并把路径、元信息、项目 skill 已用数量与 10 个上限以及逐条 skill 名称和作者交给 memory，路径、description、正文和 skill 根目录都不注入，需要时用 `skill` 工具按名加载；提取时先批量写项目 skill，超限在写任何字段前失败，再写全局 skill 和记忆字段；提供 `memoryAuthoredSkillNames` 按 frontmatter 作者汇总 memory skill，并提供字段、skill 和知识删除视图。 |
| `src/memory-store.js` | 保存全局/项目记忆、全局/项目知识库、全局/项目 skill 文件、原始归档和 memory 读取的会话记录，并执行字段校验与原子写入；每个 skill 以名字独立成目录并写 `author: memory`，冲突不覆盖，按作者扫描 memory skill；`writeSkills` 在锁内整批校验并写入，项目 skill 超过 `MAX_PROJECT_SKILLS = 10` 时拒绝且不产生部分文件，`projectSkillCount` 供提示词报告当前用量；支持清空记忆字段和按名字删除 skill；归档目录提供占用统计和按最旧优先的清理，保留指定 Session 的回合归档和会话记录。 |
| `src/memory-panel.js` | 提供 owner-only 记忆端点：GET 返回全局记忆、所请求项目的记忆、全局/项目 skill 和全局/项目知识库条目；DELETE 校验删除目标（知识条目需 `scope`）并删除单个记忆字段、memory 管理的 skill 或知识条目。 |
| `src/memory-consolidator.js` | 定义独立 Dream 第一行 `You are Dream.` 的六阶段提示词与输出 schema、候选任务筛选、固定摘要与健康度计算、全局自动间隔与模式、按项目保存的名单归属/上次尝试与成功状态、黑名单/白名单参与判断、自动到期判断、运行中项目列表和最近 50 条整理日志；Dream 不创建 Task，不占面板的 worker 并发名额；`createMemoryConsolidator` 负责选择 live Router、注册 helper 期望、按项目去重并串行执行、后台运行和每小时自动检查；子代理显式使用 `superagent-lite-worker` 预设以获得只读检查工具；结构化结果校验通过后才经 `src/memory-store.js` 写记忆和 skill，知识用 `knowledge_write` 写，失败只记录项目错误和日志。 |
| `src/memory-consolidator-panel.js` | 提供 owner-only `/superagent-lite/memory-consolidator`：GET 返回全局模式与自动间隔、各项目名单归属、运行中的项目根列表、最近整理日志、模式/间隔选项和预算，带绝对 `projectRoot` 时返回项目运行状态与上次摘要；POST 保存 `{mode, autoIntervalDays, projects:[{projectRoot, listed}]}`，或启动一次手动整理并返回 202；非法模式/项目根/间隔/名单/动作返回 400，没有 live Router 返回 409。 |
| `src/branches-panel.js` | 提供 owner-only 分支 / Worktree 端点：GET 返回本插件创建的 Worktree 与 `sl-*` 分支；DELETE 按 `kind` 删除 Worktree（保留分支）、一步删除 Worktree 和分支，或删除没有 Worktree 检出的分支。 |
| `src/message-router.js` | 把 Worker 的最终结论发给 Router。 |
| `src/router-prompt.js` | 定义并注册每个 Router 请求注入的短路由提醒：逐条写每个 worker 的功能和什么时候调用（change、report、merge、answer 四个 `dispatch_worker` 模式，`continue_worker`、`stop_worker`）；分支、任务状态和删除工具不在这里重复，由各自工具描述说明；每轮首次装配写入本轮时间标记并缓存到该轮结束，使运行时上下文快照每轮变化、GUI 每轮可见；以 order `175` 的必需运行时上下文注册，由 `router.js` 装在 Router 预设上。 |

| `src/process.js` | 以过滤环境和有界输出运行 git 与 gh。 |
| `src/report-tool.js` | 以结论和证据结束 report 任务；Git 项目校验 HEAD 和 checkout（忽略 `./tmp` 和 `./out` 下的未跟踪临时/产物文件），非 Git 项目比对启动时快照并交付。 |
| `src/review.js` | 检查已提交 diff 或非 Git 工作区内容，补建 `./tmp` 后运行独立 Reviewer；审查提示词按第一行角色 → Requirements（原始需求与 follow-ups 纯文本）→ `Always` → What/How/Tool examples/Verdict/Metadata 分层（写改工具只允许写 `./tmp`），要求能直接验证的需求用实际运行结果验证，接收 `submit_review` 并记录裁决。 |
| `src/review-scope.js` | 记录 Reviewer 是否读过改动或项目文件；按子命令和参数放行只读 git 指令（`git branch --list`、`git tag -l` 等），拒绝创建或改变分支、引用与历史的写法。 |
| `src/tmp-write.js` | 判断 `write` / `edit` 目标是否在 `./tmp`（reviewer）或 `./tmp` 与 `./out`（report worker）内，启动 worker/reviewer 前补建 `./tmp`、report worker 补建 `./out`，并识别 git status 中 `./tmp` 和 `./out` 下的未跟踪临时/产物文件。 |
| `src/task-store.js` | 读写 Task 记录和 Worker Session 映射，删除记录与映射，按锁把运行中、排队中或报告后 worker 仍在收尾的 Task 写成 `cancelled` 终态并保留记录；旧取消墓碑仍可读取。 |
| `src/project-store.js` | 保存分支标签页使用的 Git 项目根登记 `projects.json`：删除任务记录前记住项目根，读取时过滤非法路径并容忍缺失/损坏；让分支清单不依赖任务记录仍然存在。 |
| `src/project-scope.js` | 判断 Task 是否属于 Router 当前目录所在项目；Router 的任务查询、续派和状态通知共用这套项目归属检查。 |
| `src/settings-panel.js` | 提供 owner-only worker 设置读写端点，并校验模型目录；保存存档占用上限后按最旧优先清理超限归档，`POST {"action":"clean"}` 立即清理已完成任务和无任务记录的存档并返回清理条目数与体积。 |
| `src/archive-cleanup.js` | 把 Task 状态换算成需要保留的 Session：运行中、未完成、失败等仍可恢复的 Task 保护其归档，只把已完成、已合并、已取消的 Task 视为结束；提供设置保存时和 Worker 回合写入后的配额清理。 |
| `src/skill-catalog.js` | 稳定已运行 Worker/Reviewer 会话的 skill catalog，按 skill 文件的 `author: memory` 拦截由 memory skill 新增、修改或删除构成的 catalog 更新；以 `prepend` 注册在预设 catalog 监听器外层，才能看到并过滤它们在 `next()` 之后追加的 catalog；作者缺失按普通 skill 处理。 |
| `src/subagent-capacity.js` | 读取 Host 的 `maxActiveSubagents`，与面板 worker 上限比较并只做容量缺口告警；提供 Host 限额错误判别，不改写官方设置。 |
| `src/subagent-start.js` | 按已安装 subagent 服务选择启动请求形状：`0.2.2-rc.1` 把任务嵌套在 `request` 下，`0.2.2-rc.2` 到 `0.2.3-alpha.1`、`0.3.0-rc.1` 到 `0.3.0-rc.5`、`0.4.0-alpha.1` 到 `0.4.0-alpha.3` 及 `0.4.0-rc.1` 使用平铺 spec。 |
| `src/turn-guard.js` | 要求 Router 每个输入至少一个派发、续派、状态查询或非任务 answer 决定，同一轮多个决定（多个独立任务并行派发）也接受，并发送提醒。 |
| `src/validation.js` | 校验派发参数。 |
| `src/worker-settings.js` | 保存 worker 模型、并发上限和存档占用上限，校验字段与固定档位并返回 `agentOptions`。 |
| `src/worker-prompt.js` | 生成 change、report 和 merge 任务消息，并为非 Git 项目生成直接工作区路径；共享 `REPORTING` / `DATA_RULES` / `SCOPE_RULES` / `REVIEW_RULES` / `KNOWLEDGE_RULE` 常量，每条规则只出现一次。 |
| `src/worker-control.js` | 中断 Worker 会话并等待它离开运行态；删除任务用它确认 worker 已停。 |
| `src/worker-reopen.js` | 按 Worker Session 保存解冻回调，`continue_worker` 追加 follow-up 后恢复 `report_task` 交付时冻结的 worker；`agent/disposed` 时清理。 |
| `src/worker-status.js` | 提供 `worker_status` 查询本会话派发的任务（可跨项目），按项目分组并显示失败原因，发送任务停止/排队开始/Worker 回合失败的 Router 状态通知；失败通知带 `status=failed`、`requiresAction`、`taskId`、`failure` 等结构化字段。 |
| `src/branch-status.js` | 提供只读的 `branch_status`，按项目列出任务所在的 worker 分支和 worktree（对应 Task ID、tip、路径、是否已合入 base、worktree 是否干净）。 |
| `src/remove-tool.js` | 提供独立的 `remove_worker_branches`，按 Task ID 或分支名删除 worker 分支和干净 Worktree，复用 `src/merge.js` 的删除函数与按项目根队列。 |
| `src/worktree-tool.js` | 创建或进入 Git Task 的 Worktree，并保存元数据；非 Git 任务拒绝。 |
| `src/worker-stop.js` | 停止 Task：写 `cancelled`、中断 worker、立即触发启动队列、可选等待 worker 空闲，并通知 Router；同时提供 Router 的 `stop_worker` 管理工具。 |

## 测试

| 测试 | 覆盖什么 |
| --- | --- |
| `test/board.test.js` | owner 准入、公开字段投影、只读桌面运行时的 `host` 诊断与普通安装的隐藏、排队/停止/取消标记、推导面板状态（含 Git 视图不可用时被 follow-up 重新打开的 report 任务显示运行中）、停止动作、先停止再删除、任务删除与删除前记住项目根、动作校验和状态码。 |
| `test/client.test.js` | 槽位注册、中英渲染、六状态分组与筛选、只读桌面运行时提示与诊断路径、排队标记与名额释放后的就地更新、会话导航、停止运行中/排队中任务、合并/提交 PR/审查/删除分支/删除任务弹窗、任务批量删除与按状态筛选和项目范围的一键删除、设置标签页（含模型、并发上限、存档档位、占用显示、一键清理反馈，以及 Dream 的全局间隔、黑名单/白名单模式和名单选择、可滚动日志终端、手动整理项目的多选与单选、设置页共用一个保存按钮）、记忆标签页的搜索过滤/类型计数筛选/空状态/卡片折叠/全部展开收起/长文本截断、多 skill 展示/删除和错误，以及分支 / worktree 标签页的项目筛选、只读列表、删除 Worktree、一步删除 Worktree 和分支、删除分支的确认、就地更新、拒绝提示和当前项目对象的一键删除。 |
| `test/continue.test.js` | 运行中、空闲、已结束和排队/启动中 Task 的 follow-up 路径、精简续派发结构、压缩回放、记录顺序、排队 follow-up 的记录与 Agent 已创建时的直接送达、已交付 report 任务的追加与恢复、PR merge 任务恢复保持 PR 规则、旧 PR merge 记录无 mergeOperation 时按 deliveryIntent 恢复、report 续派消息文字、分支已合入/已删除（含手工删除）时拒绝且不投递、无自有提交的分支不算合并，以及发送失败回滚。 |
| `test/git-actions.test.js` | 推导状态（被 follow-up 重新打开的 report 任务保持运行中，过期未交付的 report 仍是仅回答）、审查采纳、本地合并、任意分支删除与运行中/脏工作树/被占用工作树拒绝、remote 选择、面板审查、PR 状态推导（只显示、不写任务记录）、读取任务列表不写记录、合并/发送 PR 动作前落盘可交付状态，只列 `.agents/worktrees` 与 `sl-*` 对象，以及任务记录删光后仍从项目登记列出对象、删除分支只结算任务而不删除记录和项目、分别删除 Worktree / 分支和一步删除 Worktree 与分支（含孤儿对象与分支删除失败残留）。 |
| `test/github.test.js` | GitHub 仓库解析和 reviewed SHA 发送。 |
| `test/helper-composition.test.js` | 已安装 DSH 服务下的 helper 边界和只读沙箱，以及应用级知识库读取工具对任意 agent scope 可见。 |
| `test/helper-guard.test.js` | helper 认领、重载后按 agent 复用认领描述、记忆只读工具（含联网检索/网页读取与 `skill`）与 shell 限制、Reviewer 的 `./tmp` 写入放行、`./out` 写入拒绝与只读检索。 |
| `test/helper-wiring.test.js` | `agent/created` 只为预期 helper 安装只读守卫，知识库读取工具不按 helper 注册。 |
| `test/reactivate.test.js` | 插件重载后为存活 Worker 重建工具与记忆上下文、同一 context 上的重复 apply / 重复注册不叠加、fiber 卸载后同一 context 再 apply 能重建、清掉注册后由 `session/event` 兜底恢复，以及存活 helper 跨实例仍被识别。 |
| `test/tool-visibility.test.js` | merge 任务首个 step（未建 Worktree）就能看到 `merge_branch`、`revert_branch`、`review_worker_commit`、`message_router`，误调用得到明确拒绝，`message_router` 可上报 BLOCKED。 |
| `test/memory.test.js` | memory 角色提示词（第一行角色 + 定位与职责 + `Always` + Fields and limits / Skills / Knowledge / Tools / Output / Inputs 分组，工具调用示例覆盖 read 记录、knowledge_query/get/write 和按名加载 skill，含项目 skill 10 个上限与用量、知识/skill 分工，依赖 skill catalog 的 description、按名用 `skill` 工具加载正文，提示词只列 skill 名称和作者且不含路径/description/正文/根目录）、只传记录路径与元信息、Git/非 Git 会话记录可读、全局 + 项目提取、多个命名 skill 写入、项目 skill 超限拒绝且不写字段、批量超限不产生部分 skill、达到上限仍可更新、纠正覆盖与旧 skill 迁移、同名/重复名校验、记忆字段和 skill 正文超 4,000 字符拒绝且不产生部分写入、空结果、transcript 上限、知识工具、注入文本、provider、归档和 schema。 |
| `test/memory-store.test.js` | 全局和项目记忆读写、按项目隔离、字段校验、字段清空、全局知识库去重/片段/纠正/删除、项目知识库按项目根隔离与全局+项目合并查询、跨作用域删除与损坏文件拒绝、多 skill 目录与作者、项目 skill 用量计数（含非 memory 管理的目录）、项目 skill 10 个上限与超限拒绝、批量超限不写任何新 skill、达到上限仍可更新和写全局 skill、字段和 skill 正文超 4,000 字符拒绝写入、同名冲突不覆盖、旧 skill 迁移、删除、归档。 |
| `test/memory-wiring.test.js` | 最终报告触发提取、Worker 注入项目 + 全局记忆、知识库读取工具注册在应用级且不按 agent 注册、按 Task 项目而不是 worker worktree 路径解析项目知识库、memory 和 Dream helper 都额外获得 `knowledge_write`，report worker 也获得 `knowledge_write` 并能按项目写入和删除，其余工具只读、没有 Worker Task 时按 helper 的项目绑定解析知识库、Router 只注入全局记忆、归档、提取失败不影响报告，以及 memory 写多个 skill 或删除某个 memory skill 后已结束 Worker 不再收到 catalog 更新、非 memory 管理的 skill 变化仍正常送达。 |
| `test/memory-panel.test.js` | 记忆端点的 owner 准入、项目根校验、全局/项目记忆、全局/项目 skill 与全局/项目知识库返回、字段/skill/知识删除、知识 `scope` 与 skill 删除参数校验和存储失败，以及删除后查询不再返回。 |
| `test/memory-consolidator.test.js` | 整理设置默认关闭与取值校验、全局间隔与黑/白名单归属持久化、旧版全局和每项目间隔迁移、定位与职责、`Always`、Tools 调用示例、六阶段提示词与输出 schema、候选任务筛选（跳过运行中/过期/其他项目）、字段/skill/知识合并与删除、超预算拒绝整次整理、固定摘要和健康度、无内容时不启动模型、启动时解析 live Router 与记录状态、自动到期判断与模式筛选、整理日志、Dream 不创建 Task 也不占面板 worker 名额、面板 owner/参数/动作/状态码和 Host schema 兼容。 |
| `test/branches-panel.test.js` | 分支 / Worktree 端点的 owner 准入、方法限制、删除目标校验（kind/projectRoot/branch/path）、删除 Worktree、一步删除 Worktree 和分支、删除分支的成功和拒绝映射。 |
| `test/skill-catalog.test.js` | 新会话获得 memory skill catalog，已运行 Worker 会话按作者拦截多个 memory skill 的新增、修改和删除，其他 skill 变化和 Router 会话不受影响。 |
| `test/host-patch.test.js` | 角色消息 / 子代理状态通知 / 系统提醒任务卡 Host 补丁在 `0.2.2-rc.2` 到 `0.2.2-rc.5`、`0.2.3-alpha.1`、`0.3.0-rc.1` 到 `0.3.0-rc.5`、`0.4.0-alpha.1` 到 `0.4.0-alpha.3`、`0.4.0-rc.1`、`0.2.2-rc.1` 和 DSH-go 形态下的检查、旧补丁升级、应用、重复应用、回滚，以及版本/布局/片段不匹配和区间外版本的拒绝；真实安装用例从 `DSH_INSTALL_DIR` 解析，rc.2 到 rc.5、alpha.1、0.3.0-rc.1 到 0.3.0-rc.5、0.4.0-alpha.1 到 0.4.0-alpha.3 与 0.4.0-rc.1 共用同一源码补丁。 |
| `test/host-patch-auto.test.js` | 插件启动时自动补打：从入口或 `DSH_INSTALL_DIR` 解析 Host、客户端与子代理补丁的应用/重复应用、rc.1 的仅 bundle 子代理目标、`0.2.3-alpha.1`、`0.3.0-rc.1` 到 `0.3.0-rc.5`、`0.4.0-alpha.1` 到 `0.4.0-alpha.3` 与 `0.4.0-rc.1` 子代理的 `native` 跳过、版本不支持或片段缺失/重复时只告警不写入、只读 `app.asar` 返回 `readonly` 且不尝试写入、无法解析时不动、测试进程不碰已安装 Host，以及真实 subagent 包（嵌套或提升布局）副本上的补丁与幂等。 |
| `test/host-connection.test.js` | 从 `DSH_INSTALL_DIR` 解析真实安装的 `@deepseek-ai/dsh-client-connection`，核对区间内每个版本只暴露一种认证契约：`0.2.2-rc.1` 到 `0.2.2-rc.5` 有 `requestRejection` 且不需要 `connection.authentication`，`0.2.3-alpha.1`、`0.3.0-rc.1` 到 `0.3.0-rc.5`、`0.4.0-alpha.1` 到 `0.4.0-alpha.3` 和 `0.4.0-rc.1` 相反；两种或两种都没有时失败。 |
| `test/subagent-start.test.js` | rc.2 及以后平铺 spec、rc.1 嵌套 `request` 的启动请求形状。 |
| `test/host.test.js` | 已安装 DSH 集成：schema、Worktree、Review 和报告。 |
| `test/dispatch-merge.test.js` | `mode=merge` 的分支/Task ID 解析、授权与目标校验、回退目标校验、追加到运行中的 merge worker、PR 与运行中合并/回退任务 operation 冲突拒绝、并发排队和发送失败回滚。 |
| `test/remove-tool.test.js` | `remove_worker_branches` 按 Task ID 或分支名删除 worktree 和分支、记录 `branchDeletedAt`、幂等，以及 base branch、运行中任务、脏 worktree、非本插件分支、跨项目 Task 和非 Git 目录的拒绝。 |
| `test/merge-tool.test.js` | merge worker 的目标分支合并、回退 merge commit、冲突保留和 worktree 状态限制。 |
| `test/input-attachments.test.js` | 用户文本里的本地路径、相对路径、粘贴图片/上传文件的本地路径解析、后台通知与旧轮忽略、Task 与 follow-up 附件汇总。 |
| `test/message-images.test.js` | 四种图片格式识别、按目录解析路径并保存附件、缺文件/不支持格式/缺附件服务/保存失败、单条消息数量和字节上限、路径校验，以及报告和 worker 额外审查截图的图片传递；用户输入附件由 `test/input-attachments.test.js` 覆盖。 |
| `test/non-git.test.js` | 非 Git 目录的 change/report 派发、直接工作区执行、`merge`/`land` 拒绝、工作区审查与证据、report 完成、非 Git report 启动快照比对、无 Worktree 续派发、目录后来变成 Git 仓库后的新派发/续派/活 Worker 切换、Worker 记忆/上下文注入与 memory 角色、面板无 Git 动作和任务完成状态。 |
| `test/land-all.test.js` | 双方纯新增时保留两边、同一行改写与 add/add 冲突时停下、按计划顺序合并和测试失败即停。 |
| `test/landing.test.js` | 未授权与授权后的 push/PR/merge 检查、审查前以指派分支或 `HEAD` 推送触发 CI/CD 并等结果再送审、授权随任务记录下发不再请示、分支与 reviewed HEAD 范围（完整哈希、分支名、HEAD 合法，缩写 SHA 被拒）、跨任务授权和伪造授权。 |
| `test/landing-wiring.test.js` | Worker shell guard 的安装、真实拒绝与放行、审查前推送触发 CI/CD、授权随任务记录下发不再请示、跨任务隔离。 |
| `test/worker-settings.test.js` | 设置默认值与校验、模型覆盖、并发排队、停止排队任务、review 不占名额和设置端点。 |
| `test/archive-cleanup.test.js` | 存档档位读写与非法值、设置端点的 owner 准入和未知动作、固定档位单选返回、超限时按最旧清理且保留运行中/未完成任务、一键清理结果与保留规则、清理后的占用统计和受保护 Session 状态推导。 |
| `test/preset-injection.test.js` | Router 预设挂载 agent instructions，Worker 预设保留自己的配置。 |
| `test/process.test.js` | git/gh 默认 65,536 字节上限、自定义上限和超限报错。 |
| `test/prompt-config.test.js` | Router 提示词的回复、合并授权、输入分类与 worker persona 的共同边界/压缩角色表，以及提示词与文档的一致性。 |
| `test/report-only.test.js` | report 任务的完成、`report_task` 交付后冻结、追加 follow-up 时解冻并重新打开任务、联网检索与只读查询工具放行、`knowledge_write` 放行并完成新增/纠正/删除、`./tmp` 下临时文件和 `./out` 产物放行、`./tmp` 和 `./out` 以外写文件、HEAD 被改写或切到不相关历史、弄脏 checkout 拒绝、其他任务推进 base branch 后仍可完成、伪造 Worktree 拒绝、报告提示词，以及 `mode=answer` 无 Task/Worker/命令副作用。 |
| `test/review-scope.test.js` | Reviewer 可自由读取，只读 git 子命令与只读参数放行，创建/删除/移动分支等写法被拒，diff/改动文件/非 Git 项目文件算证据。 |
| `test/review.test.js` | Reviewer 提示词的第一行角色、`## Requirements (the verdict standard)` 原始需求与 follow-ups、`Always` 段、`## Tool examples`、不带 diff、无证据裁决被拒、读改动文件算证据、`./tmp` 下的临时文件不影响 HEAD 校验，以及非 Git 工作区审查。 |
| `test/router-prompt.test.js` | 路由提醒只是中性的兜底提醒（`Routing reminder for this turn:`），含每任务路由、状态/删除工具、worker 报告与失败通知处置；dispatch 工具描述讲机制、参数描述保留原样复制请求与上下文补充约束；每轮时间标记在同一轮内稳定且跨轮变化（同一毫秒内的两轮也不相同），以及由 `router.js` 以必需运行时上下文注册。 |
| `test/routing-rule.test.js` | Router persona 按输入类型给动作、显式列出直接调用的插件工具和调用示例，工具描述讲机制与返回、参数描述补字段约束（含 report 不能 land 与 operation 的 pull-request 取值），persona 的 mode=merge 与示例明确 operation=merge/revert/pull-request；`continue_worker`、`stop_worker`、状态/删除工具与运行时兜底提醒的断言。 |
| `test/status.test.js` | 六个面板状态、优先级、失败原因只在失败状态可见、非 Git 任务审查通过即完成、被 follow-up 重新打开的 report 任务显示运行中，以及审查索引。 |
| `test/stop-tool.test.js` | `stop_worker` 的管理工具描述、停止运行中/排队中的 Task、中断 worker 并释放名额、面板按失败显示、重复停止幂等、已结束 Task 报错、跨 Router Session/项目和非法 ID 拒绝。 |
| `test/task-store.test.js` | Task 记录私有写入、Session 反查、删除记录与映射、停止为 `cancelled` 终态与幂等、写入进程的 `ownerPid` 归属与无变化不抢占、路径形 ID 拒绝。 |
| `test/project-store.test.js` | 项目根去重并持久化到 `projects.json`、并发写入不丢项目、拒绝相对路径与空路径、缺失或损坏文件按空登记读取且下一次写入可恢复。 |
| `test/turn-guard.test.js` | 每个输入至少一个决定、同一轮多个派发决定也接受、多个任务多次、路由决定工具与只读查询工具分开（任务输入、任务+状态混合输入和含 status 词的任务问句不能被一次状态查询抵销，纯状态/分支问题可由状态查询满足），提醒预算耗尽或新输入开始时清理旧未完成需求、删除决定、开始/取消通知不算输入、失败通知触发失败提醒且可由 `worker_status`/`continue_worker` 满足、提醒预算、idle 投递和中止处理。 |

| `test/validation.test.js` | `mode` 必填、`answer` 直接返回、删除参数校验，以及 change/report/merge 的参数规则和 `worktreeName` 校验。 |
| `test/launch-queue.test.js` | 失联 `starting`/`running`/`resuming` 的回收条件、`awaiting-merge`/基于交付事实的失败判定、幂等、活或新鲜的 Worker 不动、其他仍存活进程拥有的 Task 不被回收/启动/占名额、owner 进程退出后照常回收、名额释放与 pump 启动排队任务、排队期间记录的 follow-up 在 dispatch 后按序送达（含图片、跳过已送达条目和实际重复发送），Host 限额时回排队而非失败、真实启动异常仍失败、失败/取消任务不占名额、排队期间目录变成 Git 仓库的任务在启动前切换为 Git 模式，以及容量缺口告警。 |
| `test/wiring.test.js` | `apply` 把 `turn/end` 与 idle 接到派发提醒；catalog 守卫注册在最外层，能过滤预设监听器在 `next()` 之后追加的 memory skill 更新；失败的 Worker 回合把错误写入 `failure` 并注入带原因的 Router 通知，`worker_status` 能读到同一原因；启动时扫描失联记录。 |
| `test/worker-prompt.test.js` | change、report、非 Git change 与 merge（合并/回退/PR 三种独立模板）任务消息；第一行角色声明；共享规则常量（报告、范围、审查、知识库、附件）；report 的 `./tmp` 和 `./out` 写入范围、产物提示和可选知识库写入；PR 续派更新保持 PR 规则；旧 PR merge 记录按 deliveryIntent 回退 PR 模板；CI/CD 推送后等待流水线结果再送审；范围限制与自查 diff；不推断推送授权。 |
| `test/worker-status.test.js` | 状态分类、`worker_status` 按 Router 隔离并跨项目查询、按项目分组、单任务查询、失败原因与失败通知（结构化 `status`/`requiresAction`/`taskId`/`failure` 与处置文案）、取消/开始通知、旧取消墓碑隐藏和通知来源。 |
| `test/branch-status.test.js` | `branch_status` 按项目列出 Git 分支和 worktree（对应 Task ID、tip、是否已合入 base、worktree 干净/脏）、非 Git 项目跳过、忽略另一个 Router 的 Task ID，以及无 Git 项目时的空结果。 |
| `test/worker-stop.test.js` | 停止运行中 worker 后中断会话并释放名额、停止排队任务后不再启动、重复停止幂等和等待 worker 停止。 |
| `test/worktree-tool.test.js` | 可读 Worktree 与分支名、重复调用重新进入，以及旧 Task 的原命名回退。 |
| `test/worktree-compat.test.js` | `cordis.patch.yml` 的 worktree 服务行使用与官方 forge/tool-worktree bundle 相同的 id `worktree`、模块和本 bundle 配置，且只插入一行；在 `DSH_INSTALL_DIR` 下与官方 bundle 的补丁按两种顺序组合时只出现一个去重后的 worktree 服务行。 |

## 持久化

Task 文件在 `~/.dsh/superagent-lite/`，Worktree 在各项目下。

| 记录 | 路径 | 写者 |
| --- | --- | --- |
| Task | `tasks/<id>.json` | `src/task-store.js` |
| 项目根登记 | `projects.json` | `src/project-store.js`（面板删除任务记录前） |
| 旧取消墓碑 | `tasks/cancelled/<id>.json` | 旧版本保留；当前停止写回 `tasks/<id>.json` 的 `cancelled` 状态 |
| Worker Session 映射 | `tasks/sessions/<sha256(sessionId)>.json` | `src/dispatch.js` 通过 `linkWorkerSession` |
| Worktree | `<project>/.agents/worktrees/` | worktree 服务 |
| 全局记忆 | `memory/global.json` | `src/memory.js` / `src/memory-consolidator.js` 经 `src/memory-store.js` |
| 项目记忆 | `memory/projects/<sha256(projectRoot)>.json` | `src/memory.js` / `src/memory-consolidator.js` 经 `src/memory-store.js` |
| 全局知识库 | `memory/knowledge.json` | memory 角色、report worker（`knowledge_write`，`scope=global`）和 Dream 经 `src/memory-store.js` |
| 项目知识库 | `memory/knowledge/<sha256(projectRoot)>.json` | memory 角色、report worker（`knowledge_write`，`scope=project`）和 Dream 经 `src/memory-store.js` |
| 全局 skill | `~/.agents/skills/<skill名>/SKILL.md`，frontmatter `author: memory`；旧 `superagent-shared-memory` 继续可用 | `src/memory.js` / `src/memory-consolidator.js` 经 `src/memory-store.js` |
| 项目 skill | `<project>/.dsh/skills/<skill名>/SKILL.md`，frontmatter `author: memory`；旧 `superagent-project-memory` 继续可用，多个 skill 各自独立，项目最多 10 个 | `src/memory.js` / `src/memory-consolidator.js` 经 `src/memory-store.js` |
| 原始归档 | `task/archive/<sha256(sessionId+seq)>.json` | `index.js` 的 `session/event` 经 `src/memory.js` |
| memory 会话记录 | `task/archive/sessions/<sha256(sessionId)>.md` | memory 触发时 `runMemoryExtraction` 经 `src/memory-store.js` |
| 记忆整理设置与项目状态 | `memory-consolidation.json` 的 `settings.mode`（黑名单/白名单）与 `settings.autoIntervalDays`、每项目的 `listed`、按项目根哈希分开的上次尝试/成功时间、上次摘要、上次错误，以及最近 50 条整理日志 | `src/memory-consolidator.js` 经原子写入；插件计时器按全局间隔、模式和各项目上次尝试时间读取到期项目 |

目录以 `0700` 创建，文件以 `0600` 写入（`src/task-store.js:36-61`）。

## 对外接口

| 工具 | 调用方 | 用途 |
| --- | --- | --- |
| `dispatch_worker` | Router | 记录派发决定；明确要求做某件事的输入和需要核实的问题都是任务，非任务用 `answer` 直接回答或只追问一个澄清问题、不启动 Worker；`change`/`report`/`merge` 启动独立 Worker（需要核实的问题或明确要求的不改项目文件查询/编译/命令任务作为新任务时走 `report`）；change/merge 必须给出英文 `worktreeName` |
| `continue_worker` | Router | 给同一 Task 发 follow-up；已有 worker 的管理工具之一；已交付报告的 report 任务也可以追加，送达后解冻 worker，follow-up 的下一个 step 把任务重新打开 |
| `stop_worker` | Router | 直接终止已有 Task 的 worker 当前执行：写 `cancelled`、中断 worker、释放名额，面板按失败显示；不删除分支或 Worktree；与 `continue_worker` 一并属于管理工具 |
| `worker_status` | Router | 查询本 Router Session 的排队、运行、已交付、已取消和失败任务（可跨项目，按项目分组），失败任务带保存的 `failure` 原因；不派发 |
| `branch_status` | Router | 按项目列出任务所在 Git 项目的 worker 分支和 worktree（对应 Task ID、tip、路径、是否已合入 base、worktree 是否干净）；只读，不派发 |
| `remove_worker_branches` | Router | 用户明确要求时直接删除指定的 worker 分支和干净 Worktree，不建 Task、不启动 Worker |
| `create_worktree` | change worker | 创建或进入 Task 的 Worktree |
| `review_worker_commit` | change worker | 审查干净的已提交 diff |
| `submit_review` | Reviewer helper | 记录裁决；内容「通过」即通过 |
| `report_task` | report worker | 结束 report 任务并交回结论 |
| `message_router` | Worker | 把最终结论发给 Router；送达后触发 change 任务的 memory 提取 |
| `knowledge_query` | 所有角色（应用级工具，包括不使用本插件的预设；`0.3.0-rc.3` 及之后的内置 `chat` 预设只放行 `web_search`/`web_fetch`，`chat` 会话除外） | 按角色当前项目解析项目知识库，和全局知识库合并后按关键词查询（英文按单词、中文按相邻两字切分，多词按命中关键词数排序，单个关键词按子串匹配），返回 `#global:<id>` / `#project:<id>` 限定编号和匹配关键词前后的上下文片段；只读 |
| `knowledge_get` | 所有角色（应用级工具，包括不使用本插件的预设；`0.3.0-rc.3` 及之后的内置 `chat` 预设只放行 `web_search`/`web_fetch`，`chat` 会话除外） | 按 `knowledge_query` 返回的限定编号读取完整知识条目；只读 |
| `knowledge_write` | memory 角色、report worker、Dream | 按 `scope=global|project` 新增、纠正或删除知识；report worker 与 memory 同权限 |

| 端点 | 方法 | 用途 |
| --- | --- | --- |
| `/superagent-lite/tasks` | `GET` | 返回 owner 可见的 Task 列表和推导出的面板状态 |
| `/superagent-lite/tasks` | `POST` | 停止一个运行中、排队中或报告后 worker 仍在收尾的 Task：写 `cancelled`、中断 worker、释放名额；重复停止返回相同状态 |
| `/superagent-lite/tasks` | `DELETE` | 先停止运行中、排队中或报告后仍在收尾的 Task 并等待 worker 离开运行态，再删除记录和 worker 会话映射；合并或发布中的 Task 拒绝 |
| `/superagent-lite/git` | `GET` | 返回一个 Task 的提交、改动文件、本地分支、remote 和 `gh` 账号 |
| `/superagent-lite/git` | `POST` | 执行 `merge`、`publish`、`review` 或 `delete-branch` |
| `/superagent-lite/worker-settings` | `GET`、`POST` | GET 返回 worker 设置、模型目录、存档占用和档位；POST 保存 worker 模型、并发上限与存档占用上限（可能当场清理超限归档），或发送 `{"action":"clean"}` 立即清理并返回清理条目数与体积 |
| `/superagent-lite/memory` | `GET`、`DELETE` | GET 返回全局记忆、所选项目的项目记忆、全局/项目 skill 和全局/项目知识库条目；DELETE 按 `kind`（memory/skill/knowledge）、`scope`、`field`/`name` 或知识 `id` 删除单个内容（知识条目需 `scope`，项目作用域另需 `projectRoot`） |
| `/superagent-lite/memory-consolidator` | `GET`、`POST` | GET 返回整理模式与自动间隔、各项目名单归属、运行中的项目根列表、最近整理日志、间隔/模式选项和预算，带绝对 `projectRoot` 时返回项目运行状态、上次摘要和上次错误；POST 保存 `{mode, autoIntervalDays, projects:[{projectRoot, listed}]}`，或发送 `{"action":"run","projectRoot":"…"}` 启动一次手动整理（202） |
| `/superagent-lite/branches` | `GET`、`DELETE` | GET 返回本插件在 `.agents/worktrees/` 下创建的 Worktree 和 `sl-*` 分支；DELETE 用 `kind=worktree`（带绝对 `path`）只移除 Worktree、保留分支，用 `kind=worktree-and-branch` 一步移除 Worktree 并删除其分支，或用 `kind=branch` 删除没有 Worktree 检出的 `sl-*` 分支 |

| 接口 | 值 |
| --- | --- |
| 侧栏槽位 | `sidebar.panellist`，面板标签「项目任务」 |
| 主槽位 | `main` |
| Locale 命名空间 | `superagent-lite` |
| 包导出 | `.`、`./router`、`./locale/*.json`、`./icon`、`./client` |
| DSH bundle patch | `./cordis.patch.yml` |
| DSH client | Web 平台、立即注入，依赖 layout、sidebar、workspace 和 locale |

## 配置更新

| 变更 | 生效时机 |
| --- | --- |
| `cordis.patch.yml` | 下一次 bundle 加载 |
| `src/` 里的工具文字 | bundle 加载后的下一次拼装回合 |
| `client.js` 字典 | 下一次客户端 bundle 加载 |
| Task 记录 | 下一次面板加载只在显示层推导已审查的 HEAD 并采纳同一 commit 的审查，不写记录；下一次合并或发送 PR 动作才落盘 |
| GitHub remote 与 PR 事实 | PR 事实缓存 30 秒；面板刷新在缓存过期后重新读取 |
