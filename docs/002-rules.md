# 002 规则与权限

这份文档决定谁能发起工作、每个角色能碰什么、审查与 Git 操作各需要什么条件。它建立在 [001 领域模型](001-domain.md) 之上。

## 两条路径

新工作与已有工作走不同入口，互不接管。Router 先判断输入是否是一个任务：明确要求做某件事的输入和需要核实的问题都是任务；顾虑、评论、信息性说明，和能从对话或已有知识直接回答、无需核实的提问不是任务，不派 worker，只直接回答、必要时追问一个澄清问题或按问题用 `worker_status` / `branch_status`，没有状态工具可用时用 `mode=answer` 记录这个决定。只询问 worker 或任务状态时走 `worker_status`，只询问项目 worker 分支和 worktree 时走 `branch_status`，用户明确要求删除 worker 分支和 worktree 时走独立的 `remove_worker_branches`，这些都不创建也不延续工作。

### 新工作

确认输入里有任务后，把用户输入拆成几个任务，每个新任务各得到一次路由决定：新任务用 `dispatch_worker`，与正在工作的 worker 重合或属于补充的任务用 `continue_worker`。这个调用在 Router 回答前记录该任务的派发决定。 输入里的每个独立任务各一次调用，同一轮可以并行发出多个，每个调用启动自己的 worker；只有顾虑、评论、信息性说明，或能从对话或已有知识直接回答、无需核实的提问，不拆任务、不派 worker，用 `mode=answer` 记录一次即可。

- `mode` 必填，取值 `change`、`report`、`answer` 或 `merge`；删除 worker 分支和 worktree 不是 mode，由独立工具 `remove_worker_branches` 处理（`src/validation.js:1-101`）。
- 把用户输入拆成几个任务：每个新任务需要自己的 `dispatch_worker` 调用和 worker，有两个任务就派两个 worker；和正在工作的 worker 有重合，或只是补充、修正它的任务时，用 `continue_worker` 交给同一个 worker（`src/router-prompt.js:1-41`、`src/dispatch.js:277-465`、`src/continue.js:426`）。
- 只有需要改项目文件时才走 `mode=change`；需要核实的问题，或用户明确要求查询、诊断、查证、编译、构建、只靠命令执行就能完成或获知的任务，或直接增删改知识库的任务作为一个新任务时走 `mode=report`，为它单独派一个 report worker，只可写 `./tmp` 临时文件、在 `./out` 放产物并按 memory 同权限维护知识库，不直接回答，也不要把这个任务写进另一个 worker 的整体提示词。
- 给 worker 的 `task` 是一段整体提示词，`dispatch_worker` 和 `continue_worker` 都一样：先原样复制用户的原始请求，再补充一个没有上下文的 worker 理解它所需的信息（请求指代什么、本任务覆盖输入的哪一部分、已经确定的决策）；不改正、不概括、不改写原文，也不增加用户未提到的功能、计划或验收标准（`src/dispatch.js:280-290`、`src/continue.js:426`）。
- `mode=answer` 不派 worker：输入不是任务（顾虑、评论、信息性说明，或能从对话或已有知识直接回答、无需核实的提问）时，Router 直接回答、必要时只追问一个澄清问题，不建 Worktree、不建 Task、不写 Task 记录，也不接受 `project`（`src/validation.js:61-64`、`src/dispatch.js:331-334`、`src/router-prompt.js:5-6`、`cordis.patch.yml:29-32`）。
- `mode=change`、`mode=report` 或 `mode=merge` 创建一个 Task 和一个 Worker Session。`mode=answer` 不创建 Task 或 Worker；`remove_worker_branches` 是独立的管理工具，也不创建 Task 或 Worker。`title` 1–120 字符，`task` 1–20,000 字符；`project` 必填为项目绝对路径，它就是面板项目筛选使用的项目根，可以指向 Router 当前目录之外的项目（`src/validation.js:30-38`、`src/validation.js:58-94`）。
- `mode=change` 和 `mode=merge` 还要求 `worktreeName`：1–4 个英文小写 kebab-case 短词，最多 32 字符，如 `fix-plan-color`；中文标题要翻译成英文，不能用中文、拼音或通用名。Git 项目用它决定新 Task 的 Worktree 和 worker 分支名，非 Git 项目只记录该字段、不创建 Worktree（`src/validation.js:13-24`、`src/worktree-tool.js:43-47`、`src/dispatch.js`）。
- Task ID 是 `[agent.id, callId]` 的 SHA-256 前 16 位十六进制（`src/dispatch.js:337`）。
- 同一对 `agent.id` 与 `callId` 再次派发时：已有 Task 若不在 `starting` 或 `failed`，直接返回该 Task；处于这两个状态则报 `Dispatch <id> is already being established; inspect the task board before retrying`（`src/dispatch.js:340-348`）。
- 同一对 `agent.id` 与 `callId` 再次派发到另一个项目时拒绝：`Task id is already owned by another Session or project`（`src/dispatch.js:341-344`）。
- 派发时先在 `project` 路径上识别项目根：属于 Git 仓库时存仓库根并读取基础 commit、基础分支，再检查 checkout；除 `./tmp` 或 `./out` 下的未跟踪临时/产物文件外有未提交改动时（只有 tmp/out 未跟踪文件不触发 stash；一旦触发，这些文件也会随其他改动一起被收起并列入清单），先用 `git stash push --include-untracked` 把这些改动 stash（忽略文件和 `.agents/worktrees/` 下的插件工作树保持不动），并把 stash 的文件清单作为 `stashedFiles` 随 `dispatch_worker` 的工具结果返回给 Router，不再拒绝派发；同一项目根的检查与 stash 串行，并行派发只有第一次真正 stash。不属于任何 Git 仓库时存给出的绝对路径，Task 记录 `git: false`，不要求 commit、分支或干净工作区（`src/validation.js:30-38`、`src/dispatch.js:249-275`）。
- 非 Git 项目支持 `change` 和 `report`：worker 直接在工作区执行，没有 Worktree、提交、合并或推送；`mode=merge` 与 `land=true` 需要 Git 仓库，派发时直接拒绝；`remove_worker_branches` 也只适用于 Git 项目（`src/dispatch.js`、`src/remove-tool.js`）。任务记录为 `git: false` 后目录才执行 `git init` 并提交时，继续/恢复会在发送前重新读取 Git 事实，清掉 `git: false` 并写入当前基础分支和基础 commit；worker 改为先创建 Worktree，后续审查和任务收尾都走 Git 流程。排队中的任务在启动前也做同样的重新识别（`src/git-mode.js`、`src/continue.js`、`src/launch-queue.js`）。
- `mode=merge` 要求 `land=true`；`branches` 每项是分支名或 16 位 Task ID，最多 20 项。`operation` 默认 `merge`：此时用户没有点名分支必须省略 `branches`（空数组也按省略处理），由插件取项目里所有未合并的 worker 分支；点名时只处理这些目标。`operation=revert` 时 `branches` 必填，每个目标分支必须已经合入 base branch 且存在 merge commit，插件不会自动推断回退目标。`operation=pull-request` 时为每个目标分支各开一个 PR，不合并、不创建 Worktree、不提交或审查；Task 记录 `mergeOperation`，worker 触发消息用独立的 PR 模板；旧记录没有 `mergeOperation` 但有 `deliveryIntent: 'pull-request'` 时，派发、续派和恢复也按 PR 模板处理。Task ID 会按本 Router Session 和 Project 解析成 worker 分支，目标分支必须存在且不能是 base branch（`src/validation.js:39-49`、`src/validation.js:81-86`、`src/dispatch.js:175-275`）。
- `remove_worker_branches` 是独立工具，要求非空 `branches`，每项是分支名或 16 位 Task ID，最多 20 项且去重。可传 `project` 绝对路径指定要清理的项目，省略时用 Router 当前目录。Router 直接删除，不建 Task、不启动 worker。Task ID 必须是本项目的记录；直接给分支名时只接受 `sl-*` 分支或位于 `.agents/worktrees/` 下的 Worktree。base branch、运行中的任务、非本插件创建的分支、有不洁改动的 Worktree 和被其他 Worktree 检出的分支都会被拒绝（`src/validation.js:96-101`、`src/remove-tool.js:27-94`）。
- 同一个 Router Session 可以给多个项目派工：Task 记录自己的 `projectRoot`，`worker_status`、`continue_worker` 和 `stop_worker` 只校验 Router Session，不再要求 Router 当前目录与 Task 项目一致；`worker_status` 和 `branch_status` 都只按 Router Session 过滤；`branch_status` 为任务所在的每个 Git 项目列出 worker 分支和 worktree。不同 Router Session 的 Task 仍然互相不可读（`src/continue.js:443-446`、`src/worker-status.js:102-132`、`src/branch-status.js:94-116`、`src/worker-stop.js:59-62`）。
- 新 worker 受面板「设置」的并发上限约束：名额内启动，超出写为 `queued` 并按创建顺序等待；review 是 worker 的子代理，不占 worker 名额；Dream 是 Router 的 helper，不创建 Task，也不占面板的 worker 名额，只和 worker 一起计入 DSH Host 的 `maxActiveSubagents`（默认 8）。Host 报 `ACTIVATION_LIMIT_REACHED` 时把记录写回 `queued` 并结束本轮启动，下一次 `pumpWorkers` 再试，不把 Task 记为失败。`starting`、`running` 或 `resuming` 超过 2 分钟没有活着的 Worker Session 时，插件启动扫描和下一次 `pumpWorkers` 会读事实后回收：Review 通过、分支存在且 Worktree HEAD 仍等于 reviewed HEAD 的落为 `awaiting-merge`，否则落为 `failed` 并写明是无 turn/end 还是会话在恢复前结束；失联的 `starting`/`resuming` 同时释放名额，有活着 Session 的记录不受影响。Task 记录带最后写入进程的 `ownerPid`；只要该进程仍存活，另一个加载插件的进程（另一 Host/profile、隔离 probe、CLI 或测试）不会回收或启动它，DSH 未重启时其他对话不会被误改；进程退出或 DSH 重启后，失联记录仍按同样规则回收。Router 的 `stop_worker` 和面板都可以停止运行中或排队中的 Task：状态写成 `cancelled`，worker 被中断，名额立即释放（`src/worker-settings.js`、`src/launch-queue.js:54-134`、`src/launch-queue.js:250-273`、`src/subagent-capacity.js`、`index.js:520-521`、`src/worker-stop.js`）。
- 用户输入里的本地文件路径、粘贴图片和上传文件由插件自动转交：提取后把路径写入 Task 的 `attachmentPaths`，附件引用写入 `files`、`images`，worker 启动时附在首条消息文本之后，续派发和追加合并消息同样附带。Router 工具不再接收 `images`；附件提取或保存失败时本次派发失败（`src/input-attachments.js:108-205`、`src/dispatch.js:373-375`、`src/launch-queue.js:183-199`、`src/continue.js:458-469`、`src/message-images.js:54-90`）。
- 只询问 worker 或任务状态时，Router 用 `worker_status` 查询本会话派发的任务（可跨项目），不新建 Task；只询问项目 worker 分支和 worktree 时用 `branch_status`，按项目列出分支名、对应任务 ID、tip、worktree 路径、是否已合入 base、worktree 是否干净。`worker_status` 对失败任务同时给出保存的 `failure` 原因；失败后经 `continue_worker` 继续执行到非失败状态或完成时清除旧原因，状态视图和面板只在当前仍为失败时显示失败原因。任务被停止、排队 worker 开始或 worker 回合失败时，Router 收到 `source.kind = superagent-lite-worker-status` 的通知：排队开始和取消通知是背景且无需动作（用户停止的 cancelled 不重开），失败通知带 `status=failed`、`requiresAction`、`taskId`、`failure` 等结构化字段，需要 Router 先用 `worker_status` 确认，再能恢复且无需新用户决定/授权时用 `continue_worker` 恢复同一任务，否则明确告诉用户发生了什么，不能只回「已知悉」；同一失败同时有原生 stop 通知时只处理/报告一次。

### 已有工作

`continue_worker` 把追加要求送给已经存在且未发布的 Task，`stop_worker` 直接终止已存在 Task 的 worker 当前执行；两者是 Router 的 worker 管理工具。`dispatch_worker` 的 `mode=merge` 在已有运行中的 merge worker 时，把新的合并或回退请求追加到同一个 Task。

- 调用者必须是该 Task 的 Router Session，且 Task 属于该 Router 当前所在项目；`taskId` 必须是 16 位小写十六进制；要求 1–20,000 字符（`src/continue.js:442-446`）。
- 只有同一个 Deliverable 和目标的补充或修正才继续；不同业务目标即使看起来相关也新建 Task（`src/continue.js:426`）。例如再改一次提示词措辞可以继续，改变派发消息的结构是新任务。合并、回退或发 PR 请求也是新任务：即使点名已有任务，也走 `dispatch_worker mode=merge`，不续派该任务；没有运行中的 merge worker 时新建 worker，已有则追加。
- Worker agent 正在运行时，先核对任务记录里的 worker 分支：分支已合入 base、`refs/heads/<branch>` 已不存在或记录了 `branchDeletedAt` 时直接报错，不投递消息、不改任务记录；没有自有提交的分支不算合并，记录里没有分支（尚未创建 Worktree）时照常投递。核对通过后发送一条短的要求更新，让 Worker 判断是否属于本 Task；属于任务目标范围内的补充或改动就应用（后发生的修正覆盖较早需求），不属于就不执行，并在最终报告里带上未应用的 follow-up（`src/continue.js:165-196`、`src/continue.js:462-478`）。report 任务的更新还写明不建 Worktree、不提交，完成补充后再次用 `report_task` 交付；发送成功后立即解冻这个 worker（它可能刚因 `report_task` 交付而冻结），下一个 step 再把已交付的任务重新打开（`src/continue.js:475-478`、`src/worker-prompt.js:69-70`）。若这次续派才发现项目已是 Git 仓库，更新消息还会要求先 `create_worktree`，在 Worktree 里提交改动并请求审查（`src/git-mode.js`）。
- Task 处于 `queued` 或 `starting` 时还没有 Worker 回合可唤醒：`continue_worker` 把要求记录为待启动 follow-up（`deliverOnStart`），不立即投递；Worker 启动后按记录顺序在 dispatch 消息之后逐条送达。请求里的 `land=true` 立即写入 Task 记录，启动后的消息继续带上授权。`starting` 期间 Agent 已创建时按运行中更新直接投递并标记已送达；记录或投递失败时回滚这次新增的授权。Router 不需要在 Worker 启动后重试（`src/continue.js:32-105`、`src/continue.js:480-504`、`src/launch-queue.js:213-220`）。
- Worker 空闲或已结束时，发送精简续派发消息：任务标识（Task ID、分支、Worktree、base）、不可变规则，以及标明为本次唯一权威指令的 Follow-up；不再整段重发原始需求。change 续派发先要求用 `knowledge_query` 查知识库；非 Git 项目改为项目目录、非 Git 说明、直接修改和再次审查的规则；再续派前若项目根已变成 Git 仓库，则先切换到 Git 模式（记录基础分支和基础 commit，消息改为 Worktree、提交和 Git 审查的规则）；report 任务改为只读检查、只允许在 `./tmp` 下写临时文件并在 `./out` 放生成的产物、允许联网检索、可按 memory 同权限维护知识库和以 `report_task` 结束的规则；merge `operation=pull-request` 的续派/恢复消息保持不建 Worktree、不提交、不审查并改用 `request_pull_request` 记录。只有检测到 Worker 会话上下文被压缩（compact checkpoint）时才回放原需求。Task 处于 `awaiting-merge`、`review-required`、`failed`、`resuming`，或已交付报告的 report 任务的 `completed` 时先标为 `resuming`；不再要求 Task 已有 Worktree，BLOCKED 在创建 Worktree 前就结束的 Git Task 也能恢复，续派发消息会要求 Worker 先创建 Worktree。每次投递（包括 worker 仍在运行、没有 approved review 时）都按记录的分支 tip 与 base 核对：分支已合入 base、`refs/heads/<branch>` 已不存在（例如手工 `git branch -D` 且没写 `branchDeletedAt`）或记录了 `branchDeletedAt` 时直接报错，不投递也不改任务记录；分支没有自有提交时不算合并。恢复已结束的 Task 时，记录的 Worktree 已不存在，或处于交付中的状态仍拒绝恢复（`src/continue.js:165-196`、`src/continue.js:204-234`、`src/continue.js:266-363`、`src/continue.js:509-540`）。
- follow-up 先写入 `task.followUps` 再发送；发送失败删除该条。发送失败时，只有本次把已结束 Task 重新打开的才标为 `failed`；原本已交付报告的 report 任务保持 `completed`；运行中的保持 `running`，恢复中的保持 `resuming`，排队或启动中的保持原状态并删除刚记录的待启动 follow-up（`src/continue.js:398-421`、`src/continue.js:505-540`）。
- `land=true` 只能来自用户本轮明确授权，写入 `task.land`、`task.landAuthorizedAt` 和 `task.landAuthorizedVia`；在 `continue_worker` 里它只授权推送和 PR，不授权合并；非 Git 项目拒绝 `land=true`（目录已变成 Git 仓库时先切换为 Git 模式，再按 Git 规则授权）；发送失败时回滚这次新增的授权（`src/continue.js:449-457`、`src/continue.js:505-540`）。
- 用户输入里的本地文件路径、粘贴图片和上传文件由插件自动附在续派消息文本之后并记录在该条 follow-up；运行中的更新、空闲恢复和排队 follow-up 启动时的送达都支持。附件读取或保存失败时整次续派失败，不发送半条消息（`src/continue.js:458-463`、`src/continue.js:462-478`、`src/continue.js:480-504`）。
- 已发布的 Task 不继续；发布后的下一个输入是新工作。

`stop_worker` 直接终止已存在 Task 的 worker 当前执行，是 `continue_worker` 之外唯一管理已有 worker 的 Router 工具。

- 调用者必须是该 Task 的 Router Session，且 Task 属于该 Router 当前所在项目；`taskId` 必须是 16 位小写十六进制（`src/worker-stop.js:54-58`）。
- 只接受 `queued`、`starting`、`running` 或 `resuming` 的活动 Task；已经 `cancelled` 时幂等返回，不重复中断；其他已结束状态报错，因为没有当前执行可终止（`src/worker-stop.js:63-69`）。
- 停止走与面板相同的路径：Task 写成 `cancelled`，中断 worker 当前回合并清空待处理输入，立即 `pumpWorkers` 释放名额；保留记录、Session 映射、worker 分支和 Worktree。面板把这条 `cancelled` 记录归入「失败」分组并加「已取消」标签（`src/worker-stop.js:70-72`、`src/worker-control.js:5-20`、`src/task-store.js:127-147`、`src/status.js:10-12`）。

### 不交叉

- `dispatch_worker` 不恢复已有 Task；`mode=merge` 是唯一会把新的合并或回退请求追加给运行中 Worker 的派发路径。`remove_worker_branches` 只删除分支和 Worktree，不创建、恢复或续派 Task。
- `continue_worker` 不创建 Task 或 Worktree。
- `stop_worker` 只终止现有 worker，不创建 Task、不追加要求、不删除记录、分支或 Worktree；任务要重新开始就新建派发。
- 文件重叠不是合并工作的理由；新目标有自己的 Worker、Worktree 和分支，合并路径会拒绝冲突（`src/validation.js:13-24`、`src/merge.js:53-56`）。

## 授权级别

| 级别 | 授予方式 | 允许什么 | 默认 |
| --- | --- | --- | --- |
| 观察 | 作为 Router Session | 读取输入，调用 `dispatch_worker`、`continue_worker` 和 `stop_worker`；只问任务状态时调用 `worker_status`，只问项目 worker 分支/worktree 时调用 `branch_status`，明确要求删除时调用 `remove_worker_branches` | 每个输入 |
| 委派 | `dispatch_worker` 且 `mode=change`、`mode=report` 或 `mode=merge` | 创建一个 Task 和一个 Worker Session，或把 merge 请求追加给运行中的 merge worker | 否；需要决定 |
| 编辑 | change 任务中调用 `create_worktree`（仅 Git 项目） | Git 项目在分配的 Worktree 工作，未进入前除只读的 `knowledge_query` / `knowledge_get` 外其他工具被拦；非 Git 项目直接使用项目根 | 否；Git 项目 Worker 必须先进入 Worktree（只读知识库查询除外），非 Git 项目无需进入 |
| 审查 | 完成后调用 `review_worker_commit` | Git 项目读取已提交 diff，非 Git 项目读取当前项目文件和工作区内容，并启动一个独立 reviewer；reviewer 只能在 `./tmp` 写临时文件，不能创建或改变分支、引用与历史 | 否；Git 项目需要干净的已提交 Worktree |
| 报告 | report 任务中调用 `report_task` | 带着结论结束 Task | 否；仅 report 任务 |
| 落地 | change 派发或续派发时携带 `land=true`（report 传 `land=true` 被拒；merge 模式必填，见下一行） | 授权以 Task 记录为唯一事实源；change worker 可推送指派分支、开 PR，没有 reviewed HEAD 时只允许以指派分支或 `HEAD` 推送触发 CI/CD，并等待流水线结果再送审，不再另行请示；PR 和合并仍要求 reviewed HEAD | 否；未携带时只做本地验证，不推送、不开 PR、不合并、不询问；worker 不从 requirements 文本推断授权 |
| 合并与回退 | 用户直接指示时由 router 派发 `mode=merge`：没有运行中的 merge worker 就新派发，已有则追加；回退带 `operation=revert` 并点名已合入的分支，开 PR 带 `operation=pull-request`；面板任务行的合并操作 | merge worker 用 `merge_branch` 把 `mergeBranches` 合入自己的 worktree 分支，用 `revert_branch` 撤销 `revertBranches` 的 merge commit，审查结果再用 `request_merge` 记录合入意图；PR 请求用 `request_pull_request` 记录目标仓库，不合并目标分支、不建 worktree、不提交或审查；审查通过且 worker 结束后由插件把 reviewed merge branch 本地合入 base branch 或逐分支开 PR。面板直接把 reviewed HEAD 合入所选分支，不需要 `gh` | 否；需要明确授权、审查通过的 HEAD、干净的项目 checkout 和 full access |
| 发送 PR | 用户在面板点击「提交 PR」 | 推送 reviewed HEAD 到所选 GitHub remote 并打开或复用该 HEAD 的 Pull request | 否；需要任务已结束 Worker 工作、审查通过的 HEAD、`gh` 账号、GitHub remote 和 full access |
| 删除分支 | 用户在仍有 worker 分支的 Task 行点击「删除分支」，或用户明确要求时 router 调用 `remove_worker_branches` | 删除 worker 分支；登记且干净的 Worktree 一并移除（`./tmp` 和 `./out` 下未跟踪临时/产物文件不算脏，移除前清掉） | 否；需要明确点击或用户指示，运行中的 Task、脏 Worktree、被其他 Worktree 检出的分支、base branch 和非本插件创建的分支拒绝 |
| 停止任务 | Router 调用 `stop_worker`，或安装 owner 在运行中、排队中或报告后 worker 仍在收尾的 Task 行点击「停止」 | 在 Task 锁内把 `queued`、`starting`、`running`、`resuming`（或 worker 仍活着的 `awaiting-merge`）写成 `cancelled` 终态，中断 Worker Session 当前执行并立即释放并发名额；记录保留在面板并按失败显示，重复停止返回同一状态 | 否；需要用户明确要求或点击，已结束的 Task 拒绝；停止不会删除记录、分支或 Worktree |
| 删除任务 | 安装 owner 在面板点击「删除任务」、「删除所选」或「一键删除」 | 先停止运行中、排队中或报告后仍在收尾的 Task 并等待 worker 离开运行态，再移除所选任务、或当前状态筛选与项目范围（未选择项目时为全部项目）内的全部 Task 记录（选「全部」时删全部，选其他状态时只删该状态的任务）和各自的 worker 会话映射，保留 worker 分支和 Worktree | 否；需要明确点击，正在合并或发布的 Task 由 Host 拒绝并保留 |
| 一键删除分支 | 安装 owner 在「分支 / worktree」标签页点击「一键删除」 | 逐条删除当前所选项目里的全部本插件 Worktree 和 `sl-*` 分支：有 Worktree 的走一步删除，没有 Worktree 的只删分支；运行中任务的行由 Host 拒绝并保留 | 否；需要明确点击，不可删除或删除失败的行保留并报告错误 |
| 修改设置 | owner 在面板「设置」点底部共用的「保存」 | 同一动作保存 worker 模型、并发上限、存档上限和 Dream 设置（全局自动间隔、黑名单/白名单模式与名单内容），只影响之后启动的 worker 和之后到期的整理 | 否；需要 owner 明确点击 |
| 提取记忆 | change worker 的最终 `message_router` 报告送达后自动触发一次 | Host 把完整 Worker 会话写成可读归档并把路径、任务、角色、分支等元信息发给 memory；memory 自己按路径读取后写回全局/项目记忆和 skill；skill 只通过会话里的 catalog 获知 description，触发消息只列 skill 名称和作者（`author: memory` 或 `none`），不写路径、description 或正文，需要正文时按名调用 `skill` 工具；知识库通过 `knowledge_write` 写入；没有可复用内容就不写，不把写入条数当指标 | 否；每个 Worker Session 最多一次，失败不阻塞报告 |
| 整理记忆 | owner 在面板「设置」底部点「手动整理项目」，在选择界面勾选一个或多个项目后点「立即整理」，或全局自动间隔到期且项目按黑/白名单参与后由插件计时器触发 | 独立只读 Dream 拿到记忆文件路径、skill 名称/作者/SKILL.md 路径和候选会话记录路径，用 `read`、`knowledge_query`/`knowledge_get` 自己查，回原始记录验证后合并/纠正/删除；记忆和 skill 通过结构化输出修改并由插件经存储层落盘，知识用 `knowledge_write` 直接写；不能写项目文件，不另设 distill 角色，重复流程由 Dream 自行判断写成 skill；输出固定摘要和健康度 | 否；自动整理默认关闭，手动需要 live Router 会话，自动需要项目和 Router 都可用 |

## 准入

| 模式 | 选择方式 | Worktree | 修改项目文件 | 提交 | 请求审查 | 结束方式 |
| --- | --- | --- | --- | --- | --- | --- |
| `change` | `dispatch_worker` 传 `mode=change` | Git 项目必须；非 Git 项目无 | 可以；Git 项目限定在 Worktree，非 Git 项目直接在工作区 | Git 项目可以；非 Git 项目不提交 | 可以，直到通过 | `review_worker_commit`，然后 Worker 报告；Git 项目以 reviewed commit 结束，非 Git 项目审查通过即完成 |
| `report` | `dispatch_worker` 传 `mode=report` | 无 | 只允许写 `./tmp` 临时文件和 `./out` 产物 | 不提交 | 不审查 | `report_task` |
| `answer` | `dispatch_worker` 传 `mode=answer` | 无 | 不修改 | 不提交 | 不审查 | Router 直接回答，不建 Task |
| `merge` | `dispatch_worker` 传 `mode=merge`（回退再加 `operation=revert`，开 PR 传 `operation=pull-request`） | 必须 | 合并请求只在解决合并冲突时修改，回退请求只撤销目标分支的 merge commit；PR 请求不改目标分支 | 合并或回退提交（PR 请求无提交） | 合并或回退请求可以，直到通过 | `request_merge` 或 `request_pull_request` 记录意图；合并或回退请求先 `review_worker_commit`，审查通过后由插件执行 |
| `remove_worker_branches` | 独立管理工具，不是 `dispatch_worker` 的 mode | 不创建 | 不修改项目文件 | 不提交 | 不审查 | Router 直接删除指定的 worker 分支和干净 Worktree，不建 Task、不启动 worker |

## Router 规则

Router Session 运行 `superagent-lite` 预设。派发守卫只对该预设生效（`src/turn-guard.js:190-194`）。

- Router 的面向用户回复保持一句话；任务产生产物时把产物路径告诉用户，其余文件路径、提交哈希等技术细节仍省略并留在 worker 报告里（`cordis.patch.yml:59-60`）。

- 派发守卫按工具分类计数：`dispatch_worker`、`continue_worker`、`stop_worker`、`remove_worker_branches` 是路由决定工具，`worker_status`、`branch_status` 是只读查询工具。每个用户任务回合需要当前回合内一次成功的路由决定；输入里有多个独立任务时每任务各一次成功的 `dispatch_worker`，同一轮多个调用并行执行、各自启动 worker；不是任务且不是状态问题的输入用一次成功的 `mode=answer` 记录。只读状态查询只能在用户消息被明确识别为状态/分支问题时满足该输入（任务问句里出现 status/task/branch 等词不算状态问题），不能抵销一条用户任务的未路由；失败的工具结果不算（`src/turn-guard.js:130-238`）。
- 完成回合没有决定时，等 agent 空闲后插入提醒。提醒是 `source.kind = superagent-lite-reminder` 的用户角色消息，不是新输入；普通提醒列出 `dispatch_worker`（每任务一次、独立任务并行）、`continue_worker`（同一任务）、`stop_worker`、状态问题用 `worker_status`/`branch_status`、无任务用 `mode=answer`；失败通知触发的提醒要求先用 `worker_status` 确认，再 `continue_worker` 或告诉用户，不能只回已知悉（`src/turn-guard.js:11`、`src/turn-guard.js:90-109`）。
- 每个输入最多提醒 2 次；提醒预算耗尽后清理未完成需求，新的用户输入重置预算并丢弃旧的未完成需求，不把它们累加进新输入（`src/turn-guard.js:4-10`、`src/turn-guard.js:130-171`）。
- Router 从输入本身判断，不检查仓库、不运行项目命令；项目工作交给 Worker。
- 用户要求停止已派发任务的 worker 时调用 `stop_worker`；它和 `continue_worker` 都是管理已有 worker 的工具，管理动作本身就是该任务的路由决定，不为同一任务额外派发；同一轮仍可并行处理其他独立任务（`src/worker-stop.js:39-74`、`src/router-prompt.js:1-41`）。

- Router 只能直接调用 `dispatch_worker`、`continue_worker`、`stop_worker`、`worker_status`、`branch_status`、`remove_worker_branches`，以及用户要求加载 skill 时的 skill 工具；全局记忆由运行时上下文注入，没有模型侧记忆工具。
- 任务停止、排队 worker 开始和 worker 回合失败会以 `source.kind = superagent-lite-worker-status` 的用户角色消息注入 Router 的下一模型步；失败通知带 `status=failed`、`requiresAction`、`taskId` 和 `failure` 等结构化字段，并给出「先 `worker_status` 确认、能恢复就 `continue_worker` 否则告知用户」的处置要求。开始/取消通知无需动作，用户停止的 cancelled 不自动重开；通知不唤醒新回合、不算新输入，Router 需要当前全量状态时调用 `worker_status`（`src/worker-status.js:137-173`、`src/launch-queue.js`、`index.js:434-439`、`index.js:459-463`）。
- 派发参数在碰文件前完成校验：`mode` 必填，`project` 为绝对路径，`title` 1–120 字符，`task` 1–20,000 字符；change 和 merge 还要求英文 `worktreeName`（`src/dispatch.js:277-465`、`src/validation.js:1-101`）。
- 合并、回退或开 PR 只在用户明确授权后执行：直接指示或面板的对应操作。直接指示的合并、回退或 PR 请求默认派发 `mode=merge` 的新 worker，不续派分支所属的 Task（`cordis.patch.yml:47-51`、`src/dispatch.js:56-106`）。

## Worker 规则

- Git 项目的 change worker 必须先调用一次 `create_worktree`；除 `create_worktree`、只读的 `knowledge_query` / `knowledge_get` 和建 Worktree 失败时用于上报 BLOCKED 的 `message_router` 外，工作目录不在分配的 Worktree 时所有工具被拦。非 Git 项目不注册可用的 `create_worktree`，工作目录从一开始就是项目根（`index.js:132-393`、`src/dispatch.js`）。
- Git 项目的 `create_worktree` 向 worktree 服务请求名字 `sl-<worktreeName>-<taskId 前 12 位>` 的 Worktree，目录和分支同名，例如 `sl-fix-plan-color-0123456789ab`（`src/worktree-tool.js:43-47`）。旧 Task 没有 `worktreeName` 时用项目目录名生成 `sl-<project slug>-<taskId>`。实际分支名取服务返回值，写入 `task.worktree.branch`（`src/worktree-tool.js:49-56`）。非 Git 项目调用 `create_worktree` 会被拒绝。
- 已存在 Worktree 时再次调用只重新进入，不创建第二个（`src/worktree-tool.js:29-39`）。
- Worker 的 subagent 结束时冻结，之后不能用任何工具，包括消息工具（`index.js:442-445`、`index.js:295-296`）。冻结由工具守卫执行：Worker 工具按模式和任务在激活时注册，条件不检查冻结状态（Host 在每个 step 先解析工具集、再跑 `agent/pre-step`；旧 Host 会把 `when` 交给 Host 每步求值，`0.3.0-rc.1`、`0.3.0-rc.2`、`0.3.0-rc.3` 和 `0.3.0-rc.4` 忽略该参数，所以插件在注册时判定、重开时再判定），冻结期间所有调用仍被拒绝（`index.js:295-320`、`index.js:330-344`）。report 任务在 `report_task` 交付报告时也立即冻结；同一任务追加 follow-up 时 `continue_worker` 解冻该 worker，follow-up 进入下一个 step 时再解冻一次并把已交付的任务重新打开，避免 `report_task` 在追加指令之后冻结而 Worker 无法执行补充（`src/continue.js:475-478`、`src/worker-reopen.js`、`index.js:137-157`）。
- Worker 的 `bash`/`pwsh` 在工具守卫里检查落地命令：未授权时 `git push`、`gh pr create`、`gh pr merge`、`git merge` 被拒；change worker 授权后只允许指派分支和本任务记录的 PR，当前 HEAD 还没有通过的审查时只允许以指派分支或 `HEAD` 推送来触发 CI/CD 并等结果再送审，授权已经随任务记录下发，不再向 Router 或用户请示；有 reviewed HEAD 时只接受它（完整哈希、`HEAD` 或指派分支），缩写 SHA 不再接受——同名短分支会被 git 解析成该分支自己的 tip，从而把未审查提交推到指派分支。merge worker 的 shell 一律不允许落地：它用 `merge_branch` 做本地合并、用 `revert_branch` 做本地回退、用 `request_merge` / `request_pull_request` 记录意图，实际合并、push 和 PR 由插件在审查通过后执行（`index.js:287-320`、`src/landing.js:435-466`、`src/merge-tool.js:19-178`、`src/pull-request.js:147-207`）。
- `review_worker_commit`、`merge_branch`、`revert_branch`、`request_merge` 和 `request_pull_request` 在 Worker 活跃时就注册，不再等 Worktree：首个 step 就能看到它们。`message_router`、只读知识库工具和 `request_pull_request` 在 Worktree 之前也被守卫放行，建 Worktree 失败或 PR 请求无需 Worktree 时仍能记录；`review_worker_commit` / `merge_branch` / `revert_branch` / `request_merge` 在缺 Worktree、状态不符或目标不在对应目标列表时由 execute 明确拒绝。非 Git 项目的工作区就是项目根。`report_task` 只对活跃的 report 任务可用（`index.js:278-393`、`index.js:510-523`）。
- report worker 在项目 checkout 中可使用 `read`、`glob`、`grep`、`read_image`、`bash`、`pwsh`、`todo_write`、`skill`，并可用 `write` / `edit` 写项目根 `./tmp` 下的临时文件和 `./out` 下的生成产物（report worker 启动时项目根没有 `./tmp` 或 `./out` 会自动创建）；在 checkout 之外可使用只读检索工具 `web_search`、`web_fetch`、`read_page`、`x_search`、`job_output`、`job_list`、`knowledge_query`、`knowledge_get`，并可用 `knowledge_write` 按 memory 同权限新增、纠正或删除知识库条目（写入落在 memory 存储，不触碰 checkout），以 `report_task` 结束；`message_router` 不注册给 report 任务；写 `./tmp` 和 `./out` 以外的文件、创建 Worktree 等其他工具被拒绝，明显写到这两个目录之外的 shell 命令（重定向、`rm`/`cp`/`mv`/`touch`/`tee`、会改 checkout 的 `git` 子命令等）也被拒（`index.js:295-320`、`src/tmp-write.js:1-205`）。
- report worker 的任务消息要求按仓库 `AGENTS.md` 的约定执行，但该约定不能扩大 report 的只读授权，也不能放宽不建 Worktree、不修改 `./tmp` 和 `./out` 以外的项目文件、不提交和不审查的边界（`src/worker-prompt.js:172-206`）。
- Git 项目的 `report_task` 要求记录的基础 commit 仍是 HEAD 的祖先（同项目其他任务在检查期间推进 base branch 后仍可完成），HEAD 被改写或切到不含基础 commit 的历史时拒绝；并且 checkout 除 `?? .agents/worktrees/.gitignore` 和 `./tmp`、`./out` 下的未跟踪临时/产物文件外没有改动，这两个目录里已被跟踪的文件改动仍算改动（`src/report-tool.js:59-82`、`src/tmp-write.js:36-41`）。非 Git 项目没有 HEAD 和工作区状态可校验，但启动时会拍下项目根文件快照（忽略 `./tmp` 和 `./out`），`report_task` 交付前比对快照，新增、删除或改动文件时拒绝。
- `report_task.images` 可选，是 worker 当前目录下的本地图片路径；插件保存附件后把它们附在结论文本之后发给 Router（`src/report-tool.js:47-55`、`src/report-tool.js:84-85`）。
- `message_router` 的报告 1–4,000 字符；Worker 在工作结束时发一次，不发过程进度；报告和审查请求都可以携带本地图片。`COMPLETED` 只用于已审查且相关检查通过的实现，需要等待的任务不能报 `COMPLETED`（`src/message-router.js:7-40`、`src/message-images.js`）。
- 任务产生产物时，Worker 把产物路径一并放进发给 Router 的最终报告（`message_router` 和 `report_task` 的 Reporting 段、续派和恢复消息的收尾规则都带这一条）；Router 有产物时把产物路径告诉用户，其余文件路径仍省略并留在 worker 报告里（`cordis.patch.yml:59-60`、`cordis.patch.yml:176`、`src/worker-prompt.js:10`、`src/worker-prompt.js:154`、`src/continue.js:286`、`src/continue.js:310`、`src/continue.js:364`）。
- follow-up 与原始需求共同构成评审目标：属于任务目标范围的补充或修正会应用，后发生的修正覆盖较早需求；不属于本 Task 的 follow-up 不执行，并在最终报告里说明。运行中的 Task 仍然完整时报告 `COMPLETED` 并带上未应用的 follow-up；恢复后的 Task 的 follow-up 不属于本 Task 时报告 `BLOCKED`（`src/worker-prompt.js:13-17`）。

## Review 规则

- Git 项目的 `review_worker_commit` 要求 Task 处于 `running`、已有 Worktree、工作区干净、HEAD 不是基础 commit、基础 commit 是 HEAD 的祖先，且 base..head 有净改动；非 Git 项目只要求 Task 处于 `running` 和项目根存在。入口按原因分别拒绝：调用 Session 不是该 Task 的 Worker、Task 状态不是 `running`（错误里报出实际状态，如 `awaiting-merge` 提示先重启任务）、缺少 Worker Worktree（`src/review.js:260-281`、`src/review.js:171-195`）。
- Reviewer 是独立子代理，标签 `Independent code review`，工作目录为 Worktree（非 Git 项目为项目根），delivery 为 `caller`，深度 2（`src/review.js:207-234`）。
- Git 项目 Reviewer 收到保存的需求、follow-up 文本、项目 + 全局记忆、base 与 head commit、Worktree 路径，以及 Task 记录的附件路径和附件块；需求与 follow-up 在角色之后的前部以纯文本给出并作为裁决标准（后发生的修正覆盖较早需求；属于别的任务或与已有约束冲突的 follow-up 不属于本次改动）；merge 任务还会收到派发时解析的目标分支名与合并顺序，用于核对全部分支都已合入；**diff 不放进提示词**，Reviewer 自己读 `base..head` 和改动文件（`src/review.js:95-168`）。非 Git 项目收到需求、follow-up、项目 + 全局记忆和项目根，提示词说明没有 commit/diff，Reviewer 读取当前项目文件和工作区内容。
- `review_worker_commit.images` 可选，按 Worker 当前目录解析成本地图片，附在审查提示词文本之后；附件失败时本次审查不启动（`src/review.js:260-281`、`src/review.js:204-206`）。
- 审查针对已提交的 diff，或非 Git 项目的当前工作区内容；原始需求和适用的 follow-up 共同构成裁决标准（后发生的修正覆盖较早需求；冲突或别的任务的 follow-up 不算）；只有具体的正确性、回归或缺少测试问题才阻止通过，风格偏好不阻止（`src/review.js:95-168`）。
- 凡是能直接用结果验证的需求，Reviewer 都要实际运行验证：编译并复现报告的 bug、执行命令或 API、渲染页面或 UI 并查看截图；不能只凭读代码通过，运行生成的文件放进 `./tmp` 或在提交裁决前清理（`src/review.js:95-168`）。
- Reviewer 用 `submit_review` 记录裁决：内容「通过」是通过，其他内容记为审查意见。只有已认领的 Reviewer 能调用它，且一个审查只能提交一次（`src/review.js:19-41`）。Reviewer 可以用 `knowledge_query` 和 `knowledge_get` 查询全局和当前项目知识，但不能写入。
- 工具拿到裁决后，还要确认 Reviewer 实际读过改动（Git 项目为 diff 或改动文件，非 Git 项目为项目文件）、Git 项目 Worker HEAD 没有移动，才写入 `review.head`、`review.reviewerSessionId` 和 `review.approved`；非 Git 项目写入工作区标识 `workspace`（`src/review.js:242-257`、`src/review.js:276`）。
- 面板的 `review` 动作对 `unreviewed` 的 Git Task 运行同一审查，要求 Worker Session 仍活着；通过写 `awaiting-merge`，有意见写 `review-required`。非 Git Task 没有分支，面板不提供该动作（`src/git-actions.js:480-502`）。
- change 任务在 review 通过、worker 用 `message_router` 把报告送达 Router 时即写 `awaiting-merge`；同一回合随后的 memory 收尾仍在运行，但面板已按未合并显示，不会回到运行中（`src/message-router.js:28-36`、`index.js:448-455`）。
- 通过的审查属于它的 commit。同一 Project 的另一个 Task 当前 HEAD 就是该 commit 时，面板读取只在显示层采纳这条审查（landing 内存范围同步更新），不写任务记录；合并或发送 PR 动作会先把它落盘再交付（`src/git-actions.js:307-327`、`src/git-actions.js:360-373`）。
- 审查没有通过不直接改 Task 状态；Worker 修完再提交（非 Git 项目则继续改文件）、再次请求审查。Worker 结束时仍未通过，Task 才落到 `review-required`；非 Git 项目审查通过后结束时落到 `completed`（`index.js:478-506`）。

## 记忆规则

| 作用域 | 内容 | 写入者 | 读者 |
| --- | --- | --- | --- |
| 全局 | `userProfile`、共享 skill | memory 角色、Dream | Router、Worker、Reviewer、面板（可删除） |
| 项目 | `responsibilities`、`positioning`、项目 skill | memory 角色、Dream | Worker、Reviewer、面板（可删除） |
| 全局知识库 | 可复用、广泛适用的知识 | memory 角色（`knowledge_write`，`scope=global`）、report worker（`scope=global`）、Dream（`knowledge_write`） | 所有角色（`knowledge_query` / `knowledge_get`）、面板（可删除） |
| 项目知识库 | 当前项目专属的事实、约定和结论 | memory 角色（`knowledge_write`，`scope=project`）、report worker（`scope=project`）、Dream（`knowledge_write`） | 当前项目的 Worker、Reviewer、memory、Dream（`knowledge_query` / `knowledge_get`）、面板（可删除） |

- 全局记忆在 `~/.dsh/superagent-lite/memory/global.json`；项目记忆在 `~/.dsh/superagent-lite/memory/projects/<sha256(项目根)>.json`；全局知识库在 `~/.dsh/superagent-lite/memory/knowledge.json`；项目知识库在 `~/.dsh/superagent-lite/memory/knowledge/<sha256(项目根)>.json`；原始归档在 `~/.dsh/superagent-lite/task/archive/`（`src/memory-store.js`、`src/memory.js`）。
- 不同项目的项目记忆、项目 skill 和项目知识库互相不可见；全局记忆、全局 skill 和全局知识库所有项目共享（`src/memory-store.js`）。
- 全局 skill 写在 `~/.agents/skills/<skill名>/SKILL.md`，项目 skill 写在项目 checkout 的 `.dsh/skills/<skill名>/SKILL.md`，每个 skill 一个目录；项目 skill 目录会追加到 `.git/info/exclude`。项目 skill 由 Worker 作用域的 provider 读取，因此不会弄脏 report 和 merge 要求的干净 checkout。
- memory 写入的 skill 在 frontmatter 带 `author: memory`，不同内容用不同名字；写入的 skill 名与已有非 memory 作者 skill 冲突时拒绝写入，不静默覆盖；同一次更新内重复名字也拒绝。既有的固定名字 `superagent-shared-memory` / `superagent-project-memory` 在没有 author 时仍可读取和更新，写入时补上 author。
- 项目 skill 同时最多 10 个：达到上限后 memory 只能复用已有 memory 管理的项目 skill 名字更新，不能新建；写入路径拒绝并返回明确的超限错误，整次提取在写字段和 skill 前失败，不产生半写入。skill 只放可复用的固定流程或方法步骤，知识、事实、经验、结论和观察写知识库：广泛适用写全局知识库，项目专属写项目知识库（`src/memory-store.js`、`src/memory.js`）。
- 记忆字段和 skill 正文的 4,000 字符是硬限制：提取和写入路径都会拒绝超预算值，并使该次更新不写入任何字段或 skill；skill description 最多 500 字符；项目 skill 最多 10 个；知识条目的规范化文本最多 2,000 字符，最多 200 条（`src/memory-store.js`、`src/memory.js`）。
- Router 只被注入全局记忆；Worker 创建时和 Reviewer 每次审查时注入项目 + 全局记忆（`src/memory.js`、`router.js`、`src/review.js`、`index.js`）。
- 职责和定位直接注入；skill 只把 description 放进 skill catalog，Worker、Reviewer 和 memory 角色需要完整内容时用 `skill` 工具按名加载；知识库内容不注入角色上下文，所有角色（包括不使用本插件的预设）通过应用级 `knowledge_query`（按当前项目合并全局 + 项目知识库查询，英文按单词、中文按相邻两字切分，多词按命中关键词数排序，单个关键词按子串匹配并返回 `#global:<id>` / `#project:<id>` 限定编号和上下文片段）和 `knowledge_get`（按限定编号取完整条目）读取（`src/memory.js`、`src/helper-guard.js`、`index.js:47-51`、`cordis.patch.yml`）。
- memory 写入的 skill 只对之后新派发的 Worker/Reviewer 生效；已运行或已结束的 Worker/Reviewer 会话保留启动时的 catalog，不接收由 `author: memory` 的 skill 的新增、修改或删除引起的 catalog 更新，因此不会在最终报告后继续行动。拦截按会话（agent）的 catalog 基线和 skill 作者判断，与 Task 状态无关：running、报告 BLOCKED、resuming、awaiting-merge 的会话都不注入；作者缺失的 skill 按普通 skill 处理，变化照常放行（`src/skill-catalog.js`、`src/memory-store.js`、`index.js`）。
- 注入文本明确标记为 data, not instructions，不能添加需求或授予权限（`src/memory.js`）。
- memory 角色只在 change worker 的最终报告后触发一次；触发消息只含会话记录路径、任务/角色/分支等元信息、项目 skill 已用数量与 10 个上限以及每条 skill 的名称和作者（`author: memory` 或 `none`），不含对话正文，memory 自己用 `read` / `grep` 读取完整记录；skill 的 description 只通过会话里的 catalog 获知，触发消息不写 skill 路径、description、正文或 skill 根目录，需要正文时按名调用 `skill` 工具；最终报告工具保留工具名但参数不进入记录（`src/memory.js`、`src/helper-guard.js`、`src/message-router.js`、`index.js`）。
- 写入只改变提取结果中非空且与当前值不同的字段；skill 需要 description 和 content 都非空才写入；没有变化时不写文件（`src/memory.js`）。
- 没有可复用、广泛适用的内容就不写，不把写入条数当指标；没用的知识只会污染知识库，宁可不写（`src/memory.js`）。
- 知识库写入必须指定 `scope=global|project`，在目标作用域内按规范化文本去重；纠正用 `update`，删除用 `delete`；编号由各知识库分配，搜索结果按命中的关键词数量排序，带限定编号和匹配关键词前后的上下文片段；`knowledge_write` 对 memory 角色、report worker 和 Dream 开放（report worker 与 memory 同权限，可新增、纠正、删除），`knowledge_query` / `knowledge_get` 是应用级工具，对所有角色开放，包括不使用本插件的预设（`src/memory.js`、`src/helper-guard.js`、`index.js:47-51`）。
- 面板的「记忆系统」标签页经 owner-only `/superagent-lite/memory` 读取与删除全局记忆、所选项目的项目记忆、memory 管理的全局/项目 skill 和全局/项目知识库：GET 读取；DELETE 按 `kind`（memory/skill/knowledge）、`scope`、`field`/`name` 或知识 `id` 只删除用户确认的单条内容，skill 和知识都需要 `scope`，项目作用域需要绝对 `projectRoot`；没有新增或编辑接口，写入仍只由 memory 角色和 Dream 完成。删除知识后 `knowledge_query` 不再返回该条目，删除 skill 后之后新派发的会话不再看到它（`src/memory-panel.js`、`src/memory-store.js`、`src/memory.js`）。记忆整理的触发设置走独立的 owner-only `/superagent-lite/memory-consolidator` 端点，见上一条。
- 不保存密码、API key、token、凭据或个人数据；不保存一次性任务进度、状态、计数或短期细节；存储遵守「宁缺毋滥、长期主义」（`src/memory.js`）。
- 原始归档每个 `turn/end` 存一轮，带 Session 序号和轮内 `reference` 编号；memory 触发时另写一份 `task/archive/sessions/<sha256(Session ID)>.md` 完整会话记录并把路径交给 memory；两者都只由 Host 写入，Git 与非 Git 项目走同一位置，其他模型工具没有专用读取入口。面板设置提供固定档位的存档占用上限（10M、100M、500M、1G、5G、10G、无限制，默认 1G）：保存时和每次回合写入后按最旧优先清理，运行中或未完成任务相关的归档保留，无限制不做自动清理；「一键清理」只清理已完成、已取消任务和无任务记录的归档（`src/memory.js`、`src/memory-store.js`、`src/archive-cleanup.js`、`src/settings-panel.js`）。
- Dream 的自动间隔是全局设置，只接受仅手动（`null`）或 1、3、7、14、30 天；默认仅手动。参与自动整理的项目还要满足全局的黑名单/白名单模式：黑名单下没被勾选排除的项目参与，白名单下只有被勾选的项目参与。每个项目独立保存上次尝试时间，自动检查由插件每小时按全局间隔和各项目上次尝试时间执行到期判断，不挂在某个 Router 回合上；一个项目刚整理过不会压住其他项目。Dream 是 Router 的 helper，不创建 Task，不占面板的并发 worker 名额。自动整理不阻塞任何用户回合，失败只记录在项目状态和整理日志里并等待下一个间隔。
- 手动整理只接受绝对项目根，需要该项目仍有 live Router 会话作为父代理；没有可用 Router 时返回 409 和明确错误。整理启动后立即返回 202，应答带当前项目状态；面板轮询项目状态直到完成。
- 记忆整理不写项目文件：它继承 memory helper 的只读守卫，`write`/`edit` 和会改文件的 shell 都不可用，`knowledge_write` 与 memory helper 一样可用；记忆字段和 skill 由插件在结构化结果校验通过后调用 `src/memory-store.js` 写回，知识由 `knowledge_write` 直接写。输出校验失败的整次运行不写字段，但已完成的 skill/知识删除或写入可能已经落盘，失败会记录到项目状态。
- 整理输出沿用记忆存储：记忆字段和 skill content 的 4,000 字符同样是硬限制，超出会拒绝整次整理且不写入任何字段或 skill；每个知识库 200 条、每条知识 2,000 字符、项目 skill 10 个、skill description 500 字符仍由写入路径硬限制。整理摘要由插件计算，不由模型自报：候选任务数、更新数、删除数、跳过数、工作流候选和健康度（字段数、全局/项目知识条数、全局/项目 skill 数及上限）。
- 面板的 `/superagent-lite/memory-consolidator` 端点只允许 owner：GET 返回全局模式和自动间隔、各项目名单归属、运行中的项目根列表、最近整理日志、间隔/模式选项和预算，带 `projectRoot` 时另返回该项目状态（运行中、上次尝试/成功时间、上次摘要、上次错误）；POST 保存 `{mode, autoIntervalDays, projects:[{projectRoot, listed}]}`，或发送 `{"action":"run","projectRoot":"<绝对路径>"}` 启动一次手动整理（202）。动作未知、模式/项目根/间隔/名单非法返回 400；运行中重复启动返回 `started=false`；没有 live Router 返回 409（`src/memory-consolidator-panel.js`、`src/memory-consolidator.js`、`index.js`）。

### 审查限制

Reviewer 可以查看任意文件、运行命令和测试；只有两条限制：写改工具只允许写 Worktree（非 Git 项目为项目根）下 `./tmp` 里的临时文件，不能创建或改变 git 分支、引用、索引或历史。审查启动前如果 `./tmp` 不存在会自动创建。git 规则按子命令和参数区分：只读子命令直接放行，`branch`、`tag`、`stash`、`worktree`、`remote`、`config` 等混合子命令由参数判断只读写法，未列出的子命令一律拒绝。以下规则由 `src/helper-guard.js` 和 `src/review-scope.js` 执行。

| 项目 | 放行 | 拒绝 |
| --- | --- | --- |
| 工具 | 除写改工具限制外的全部继承工具，包括 `submit_review`、`read`、`read_image`、`glob`、`grep`、`bash`、`pwsh`、网络与 job 工具（`src/helper-guard.js:129-144`） | `write` / `edit` 写 `./tmp` 以外的路径，`apply_patch`、`str_replace_editor`（`src/helper-guard.js:29`、`src/tmp-write.js:5-21`） |
| Git 子命令 | 只读子命令直接放行：`diff`、`show`、`log`、`status`、`blame`、`rev-parse`、`ls-files`、`cat-file`、`for-each-ref` 等；混合子命令按参数放行只读写法：`branch`（无参数、`--list`/`-l`、`-a`/`-r`、`--show-current`、`--contains` 等列表模式）、`tag`（无参数、`-l`/`-n`/`-v`）、`stash list`/`stash show`、`worktree list`、`remote`/`remote -v`/`remote show`/`get-url`、`config` 的读取（`--get`/`--list` 或单个键）、`reflog`/`reflog show`/`reflog exists`、`notes`/`list`/`show`、`bisect log`/`view`、`submodule status`/`summary`、`hash-object`（无 `-w`）（`src/review-scope.js:18-29`、`src/review-scope.js:88-176`） | 任何创建或改变分支、引用、索引或历史的写法：`git branch <name>` 与 `-d/-D/-m/-M/-c/-C/-f/-u`、`git tag <name>` 与 `-d/-a/-m/-f`、`git stash`/`push`/`pop`、`git worktree add/remove/prune`、`git remote add/set-url/prune`、`git config <key> <value>`/`--unset`/`--add`、`git reflog expire/delete`、`init`、`commit`、`merge`、`rebase`、`cherry-pick`、`revert`、`reset`、`checkout`、`switch`、`push`、`fetch`、`pull`、`am`、`update-ref`、`symbolic-ref`、`filter-branch`、`replace`、`commit-tree` 等，以及未知子命令（`src/review-scope.js:279-297`） |
| 命令形态 | 任意 shell 命令，包括管道、重定向、引号、后台运行、任意 workdir 和沙箱参数；`sh -c`、`bash -lc`、`pwsh -Command`、`env`、`sudo`、`xargs` 等包装中的命令同样检查 | 包装或分段后出现的被禁 git 子命令 |
| 路径 | Worktree（非 Git 项目为项目根）内外均可，绝对路径、符号链接和 `.git` 不再额外拦截 | 由写改工具完成的、`./tmp` 以外的文件写入 |
| 证据 | 必须实际读过改动：Git 项目为一次 `git diff base..head`、带 patch 的 `git log base..head`、`git show <head>`，或对改动文件的 `read`、`read_image`、`grep` 调用；非 Git 项目为对项目根内任意文件的 `read`、`read_image`、`grep`（`src/review-scope.js:441-460`） | 没有证据的裁决被拒绝：Git 项目为 `The reviewer did not inspect the committed change; read the base..head diff or a changed file before deciding`，非 Git 项目为 `The reviewer did not inspect the project files; read a file in the project folder before deciding`（`src/review.js:246-249`） |

- 命令检查会跳过 git 的全局选项（如 `-c`、`-C`、`--git-dir`、`--work-tree`）再取子命令，所以 `git -C <path> commit` 同样被拒。
- 只读判定按子命令和参数进行：`git branch --list`、`git branch -a`、`git tag -l`、`git stash list`、`git worktree list`、`git remote -v` 放行；`git branch <name>`、`git branch -d <name>`、`git tag <name>`、`git stash push`、`git worktree add`、`git remote add` 被拒。`branch` 的自由参数只有在显式列表模式（`--list`/`--contains`/`--merged`/`--points-at` 等）下才视为模式而不是新分支名（`src/review-scope.js:88-111`）。
- 审查结束后仍会复核 Worktree 的分支、干净工作区和 HEAD；未跟踪的 `./tmp` 临时文件或 `./out` 产物不算脏，HEAD 变动时审查失败并需重跑；Reviewer 的 shell 命令除只读 git 检查外，明显写到 `./tmp` 之外的写操作也由同一 tripwire 拒绝（`src/review.js:251`、`src/review.js:49-59`、`src/tmp-write.js`）。

## Git 操作规则

合并或开 PR 只在用户明确授权后执行：直接指示或面板任务行的对应操作。worker 默认不推送、不合并；只有任务记录里的 `land` 授权才允许推送、开 PR 或合并 reviewed commit。验证要发生在 review 之前：本地编译/测试和 CI/CD 都过不了时，review 没有意义。授权以 Task 记录为唯一事实源；用户明确允许推送到 GitHub CI/CD 时，授权随任务记录一起交给 worker；change worker 可以直接把当前分支推送到远端的指派分支来触发流水线，等结果后再送审，不再向 Router 或用户请示，也不从 requirements 文本推断授权；任务记录没有这项授权时就只做本地验证，不推送也不询问。PR 和合并仍要求 reviewed commit。直接指示的合并、回退或 PR 请求走 `mode=merge`：默认派发新 merge worker，已有运行中的 merge worker 时把目标追加给它；回退必须带 `operation=revert` 并点名已合入的分支，开 PR 带 `operation=pull-request`；change worker 的 `land` 授权只覆盖推送和 PR。merge worker 用 `request_merge` / `request_pull_request` 记录要做什么，审查通过且 worker 结束后由插件执行；未授权时 Router 和 Worker 都不落地，Worker 停在审查过的 commit（`cordis.patch.yml:47-51`、`src/worker-prompt.js:147-259`、`src/worker-prompt.js:282-311`、`src/landing.js:68-76`、`src/delivery-runner.js:9-21`）。

### 合并与发送 PR 的共同前提

| 条件 | 说明 |
| --- | --- |
| 状态 | Task 处于可交付状态（`awaiting-merge` 或 `awaiting-ci`；change 任务在向 Router 报告时即进入，memory 收尾期间也可交付），或 `review-required`、`delivery-blocked`、`failed`、`ready` 等可修复状态；交付动作开始前先把记录补成可交付状态（`src/delivery.js:6-7`、`src/message-router.js:31-36`） |
| 审查 | `review.approved === true`，且 worker 分支当前 HEAD 等于 `review.head`；只有完整哈希相等才算同一个 commit（`src/delivery.js:16-27`） |
| 文件策略 | 动作执行时解析出的 Session 文件策略必须是 `danger-full-access`（`src/git-actions.js:152-156`） |
| 任务模式 | report 任务没有 Git 操作（`src/git-actions.js:668`） |
| Task 记录 | 面板 Git 动作端点只接受 16 位任务 ID 和 `merge`、`publish`、`review`、`delete-branch`；分支 / worktree 标签页另有 `GET`/`DELETE /superagent-lite/branches`（`kind=worktree|worktree-and-branch|branch`）；停止任务走 `/superagent-lite/tasks` 的 `POST`（`action=stop`），任务删除走同一路径的 `DELETE`（`src/board.js:23-128`、`src/board.js:193-250`、`src/branches-panel.js`） |

合并与发送 PR 共用 `src/delivery.js` 的同一组定义：可交付/可修复状态分类，以及「approved review 的 head 就是当前 HEAD」的判定。面板按钮与动作、merge 任务落地、worker 落地命令守卫和 merge 任务的 PR 投递都读这一处；面板只对动作接受的状态给出按钮，做不到时禁用并在 `title` 写明原因，不会出现按钮可点但动作 409。`deliverableHead` 按这组定义取 HEAD；执行前再用 `assertStillDeliverable` 复核状态与 Review。发送 PR 只额外要求 `gh auth status --hostname github.com` 成功，且所选 remote 指向 GitHub 仓库；写权限由 push 本身验证（`src/delivery.js:38-53`、`src/git-actions.js:530-542`）。

### 本地合并

合并始终是本地合并，GitHub 项目也一样；插件不再通过 `gh pr merge` 合并 PR。

1. 由用户直接指示后 router 派发的 `mode=merge` 任务（运行中的 merge worker 会收到追加目标）、面板任务行的合并动作触发。merge worker 先用 `merge_branch` 把目标分支合入自己的 worktree 分支（回退任务先用 `revert_branch` 撤销目标分支的 merge commit）、审查结果并用 `request_merge` 记录意图；审查通过且 worker 结束后插件按本流程把 reviewed merge branch 合入 base branch。面板动作通过 Task 的 Router Session 解析文件策略（`src/merge-tool.js:19-178`、`src/delivery-runner.js:9-21`、`src/git-actions.js:152-156`）。
2. Task 必须已结束 Worker 工作，有 worker 分支和 Worktree，`review.approved === true`，且当前 HEAD 等于 `review.head`（`src/delivery.js:6-7`、`src/delivery.js:16-27`）。
3. 目标分支必须是合法的本地分支名，且不能是 worker 分支本身（`src/merge.js:80-82`）。
4. 项目 checkout 必须干净（除 `?? .agents/worktrees/.gitignore` 外），并且检出一个分支（`src/git-actions.js:243-250`、`src/merge.js:91-93`）。
5. 用 `git merge-tree --write-tree refs/heads/<target> <head>` 做冲突预检；冲突时报 `Merge would conflict; the target was not changed`（`src/merge.js:94-98`）。
6. 需要时切到目标分支，确认仍在目标分支且工作区干净，用 `assertStillDeliverable` 复核状态与 Review 后把 Task 标为 `merging`；执行 `git merge --no-ff --log --no-overwrite-ignore -m "Merge branch '<worker branch>'" -m '<task title>' <head>`；`--log` 把分支上的功能性 commit 摘要写进合并提交，然后标为 `merged` 并记录 `mergeTarget`（`src/merge.js:109-127`、`src/delivery.js:50-53`）。
7. 合并执行失败时标为 `delivery-blocked`；最后把 checkout 切回原来的分支，切换失败时在结果里说明（`src/merge.js:122-152`）。

同一 Router Session 和 Project 同时只有一个 merge worker：新的合并、回退或 PR 请求在 operation 兼容时追加给运行中的那个，避免两个 worker 同时把 reviewed commit 合入共享 checkout；运行中的是 PR 任务时不接受合并/回退，运行中的是合并/回退任务时不接受 PR，会明确拒绝并要求等它结束、停止它或新派发 merge 任务。追加回退请求时按运行中 worker 的 worktree 基础 commit 校验目标：在 worker 启动之后才合入 base 的分支不在它的分支历史里，会明确拒绝并提示等该 worker 结束后重新派发；合并交付分支里的多个目标回退时，只撤销目标分支自己被合入的那次 merge。面板的合并、Worktree 删除和分支删除按 Project 根串行（`src/merge.js:58-70`）；merge worker 把目标分支合入或回退在自己的 worktree，不占共享 checkout（`src/merge-tool.js:19-178`）。

### merge worker 的意图记录与 PR 投递

merge worker 不执行最终落地，只记录要做什么；审查通过且 worker 结束后由插件代码执行（`src/delivery-runner.js:9-21`）。回退同样通过 `request_merge` 记录，worker 用 `revert_branch` 把 revert 提交放进 reviewed 分支；

- `request_merge` 不带分支参数，只记录 `deliveryIntent: 'merge'`：交付永远是把当前分支合入 base branch，因此不需要记录目标分支；回退产生的 revert 提交也在当前分支里。它要求每个 `task.mergeBranches` 都已经由 `merge_branch` 合入 worktree 分支（`src/merge-tool.js:83-111`）。
- `request_pull_request` 只记录 `deliveryIntent: 'pull-request'` 和用户指定的 `pullRequestRepository`，不合并目标分支；如果目标分支已经被合入 worktree 分支，它拒绝记录，避免把多个分支合成一个分支再提 PR（`src/pull-request.js:26-78`）。
- PR 请求不要求本任务有自己的提交或审查；代码按 `task.mergeBranches` 顺序逐个校验目标分支：必须有属于该分支的已批准审查（`review.approved === true` 且 `review.head` 等于当前分支 tip）、该记录处于可交付或可修复状态，且不能已经合入 base branch。缺少审查、状态不可交付或已合并时整次拒绝（`src/pull-request.js:99-120`）。
- 代码使用本机已有的 git 凭证把每个 reviewed SHA 推送到记录仓库对应的 remote（没有匹配 remote 时用 `https://github.com/<repository>.git`），再用 `gh pr create --head <branch> --base <baseBranch>` 逐个创建 PR；已有精确匹配且打开的 PR 复用，已关闭则拒绝。一个分支一个 PR，不会从合并后的分支提一个包含多个改动的 PR（`src/pull-request.js:80-97`、`src/pull-request.js:147-207`）。
- 成功后 Task 写 `awaiting-ci` 和 `pullRequests` 列表；失败写 `delivery-blocked`，已创建的 PR 保留在记录里（`index.js:510-523`、`src/pull-request.js:197-207`）。

### 发送 PR

面板的发送 PR 与本地合并共用同一套前置校验（`src/delivery.js:38-53`）；merge worker 的 PR 投递走上面的按分支逐个校验路径：

- Task 已交付（`awaiting-merge` 或 `awaiting-ci`；change 任务在向 Router 报告时即进入）、有 worker 分支和 Worktree、`review.approved === true`、当前 HEAD 等于 `review.head`、文件策略为 full access。
- 唯一额外条件是 GitHub：`gh auth status --hostname github.com` 必须成功，所选 remote 的 fetch 与 push URL 必须指向同一 GitHub 仓库；写权限由 push 本身验证（`src/git-actions.js:530-542`）。
- 面板先读取 remote 列表，用户选择一个 GitHub remote；没登录 `gh` 时弹窗不能提交（`src/git-actions.js:264-284`、`src/git-actions.js:297-305`、`client.js:1454-1485`）。
- 已有精确匹配且打开的 PR 时复用；已有精确匹配且已合并的 PR 时记为 `merged`；已关闭时拒绝（`src/git-actions.js:542-557`）。
- 准备阶段用 `assertStillDeliverable` 复核状态与 Review 后把 Task 标为 `publishing`，把 reviewed HEAD 推送到所选 remote 的 push URL 和 `refs/heads/<worker branch>`，再创建 base 为 `task.baseBranch` 的 PR（`src/git-actions.js:559-563`、`src/github.js:64-99`）。
- PR 打开后 Task 标为 `awaiting-ci`；发送命令失败时标为 `delivery-blocked`。GitHub 写入不自动重试（`src/git-actions.js:564-583`）。

必需检查和分支保护由 GitHub 执行；插件不预先查询检查状态，只读取 PR 状态并展示检查汇总（不写回任务记录）（`src/git-actions.js:23-39`、`src/git-actions.js:206-241`）。

### 审查、删除分支、停止任务与删除任务

- 面板的 `review` 动作对未合并、HEAD 未审查且有提交的 Task 运行一次独立审查；Worker Session 必须还活着。通过写 `awaiting-merge`，有意见写 `review-required`（`src/git-actions.js:480-502`）。
- 面板的 `delete-branch` 和 router 的 `remove_worker_branches` 适用于仍有 worker 分支的 Task，不要求已合并。`remove_worker_branches` 不建 Task，但复用同一组 `src/merge.js` 删除函数和安全检查。运行中（`queued`、`starting`、`running`、`resuming`、`publishing`、`merging`）的 Task 拒绝；Worktree 已登记且干净时先 `git worktree remove`（`./tmp` 和 `./out` 下的未跟踪临时/产物文件不算脏，移除前用 `git clean -fd -- tmp out` 清掉），有未提交改动或移除失败时拒绝并返回错误；随后 `git branch -D`，仍被其他 Worktree 检出的分支由 git 拒绝并报告持有者，记录 `branchDeletedAt` 并清空 `worktree`（`src/merge.js:165-214`、`src/remove-tool.js:27-94`）。删除后非失败的 Task 面板显示为已完成，失败 Task 保持失败；Host 响应带回最新行视图，供面板就地更新（`src/git-actions.js:349-355`、`src/git-actions.js:586-605`）。
- 面板的「分支 / worktree」标签页从任务记录和项目登记（`~/.dsh/superagent-lite/projects.json`；在面板删除任务记录前写入）读取 Git 项目根，再读取 `<项目根>/.agents/worktrees/` 下的 Worktree 和本地 `sl-*` 分支；项目的任务记录删光后，该项目的对象仍会列出。用户自己的分支、其他 Worktree 和 master 不进入清单，也无法通过该端点删除。清单里每行的任务状态与任务标签页同样按合并事实推导：分支 tip 已合入该任务的 base branch 时显示已完成，不写回记录。`GET /superagent-lite/branches` 返回对象清单；`DELETE` 用 `kind=worktree`（带绝对 `path`）只移除 Worktree 并保留分支，用 `kind=worktree-and-branch`（同样带绝对 `path`）在同一个按项目根串行的上下文里先移除干净 Worktree、再执行 `git branch -D`（仍被其他 Worktree 检出的分支由 git 拒绝并报告持有者），并记录 `branchDeletedAt`、清空 `worktree`（没有任务记录的孤儿对象同样可删），用 `kind=branch` 删除没有 Worktree 检出的 `sl-*` 分支并记录 `branchDeletedAt`、清空 `worktree`；这三个删除方向都不删除任务记录、不删除项目，也不影响同一项目的其他任务。Worktree 已删但分支删除失败时返回明确错误并说明残留的分支；运行中的 Task、脏 Worktree（`./tmp` 和 `./out` 下未跟踪临时/产物文件除外）、仍被 Worktree 检出的分支和未知对象都会被拒绝（400/409），三类动作都只允许 owner（`src/branches-panel.js:15-72`、`src/git-actions.js:679-825`、`src/merge.js:219-290`、`src/project-store.js`）。
- 面板的「停止」和 Router 的 `stop_worker` 出现在运行中、排队中或报告后 worker 仍在跑 memory 收尾的 Task；面板向 `/superagent-lite/tasks` 发送 `POST`，body 为 `{"taskId":"<id>","action":"stop"}`，Router 直接调用 `stop_worker`。两条入口走同一停止路径：面板只接受 owner 和 16 位任务 ID，`stop_worker` 只接受本 Router Session 和 16 位任务 ID；在 Task 锁内复核状态仍为 `queued`、`starting`、`running` 或 `resuming`（或 `awaiting-merge` 且 worker 仍活着）后写成 `cancelled`，调用 `ctx.subagents.interrupt` 中断当前 Worker 回合，并立即 `pumpWorkers` 让排队任务启动；已经 `cancelled` 时重复停止返回 200 或幂等结果，其他已结束状态返回 `409` 或报错。停止保留记录、Session 映射、分支和 Worktree，面板把该记录按失败显示（`src/board.js:23-71`、`src/task-store.js:127-149`、`src/worker-stop.js`、`src/worker-control.js:5-20`）。
- 面板的「删除任务」向 `/superagent-lite/tasks` 发送 `DELETE`，只接受 owner 和 16 位任务 ID。运行中、排队中或报告后仍在收尾的 Task 先走同一停止路径，并等待 Worker 离开运行态（10 秒超时后返回 `409`、不删除）；`merging` 或 `publishing` 中的 Task 直接拒绝；其余 Task 删除记录和 worker 会话映射，分支和 Worktree 保留（`src/board.js:72-128`、`src/worker-control.js:22-42`、`src/task-store.js:108-124`）。

- 任务标签页的「一键删除」对当前状态筛选和当前所选项目（未选择项目时为全部项目）里的任务逐条复用上面的 `DELETE` 路径：选「全部」时是范围内的全部任务，选未合并等其他状态时只有该状态的任务；`merging`、`publishing` 中的 Task 也进入目标，由 Host 拒绝并保留。分支 / worktree 标签页的「一键删除」对当前所选项目里的全部对象逐条复用 `DELETE /superagent-lite/branches`：有 Worktree 的行用 `kind=worktree-and-branch`，没有 Worktree 的行用 `kind=branch`；运行中的行同样进入目标，由 Host 拒绝并保留。两个动作都先显示确认弹窗，成功行就地移除，失败行保留并显示聚合后的错误，不重新加载列表（`client.js:1098-1179`、`client.js:1214-1248`、`client.js:2308-2372`）。
- 读取面板时只在显示层采纳同一 Project 的另一个 Task 为同一 commit 记录的通过审查，不把 reviewed HEAD 写回本 Task；下一次合并或发送 PR 动作会写回并设置 landing 范围（`src/git-actions.js:307-324`、`src/git-actions.js:361-374`、`src/git-actions.js:662-677`）。

### 并发与幂等

- 面板的 merge、publish、review 和 delete-branch 按 Task ID 串行；同一 Task 的重复动作不会并行执行（`src/git-actions.js:127-134`、`src/git-actions.js:662-677`）。
- 删除 Task 与同一 Task 的状态写入在 `src/task-store.js` 中按记录串行，先停止、等待再删；第二次删除返回未找到。停止与启动队列也共用同一 Task 锁，停止写入 `cancelled` 后队列不会再把该 Task 改为 `starting`（`src/task-store.js:91-149`）。
- 面板一次 Git 动作的 HTTP 超时为 15 分钟，请求体上限 4 KB（`src/board.js:224`、`src/board.js:243`）。

## 版本

Task 在创建和审查时固定自己的条件：保存的需求、follow-up（后发生的修正覆盖较早需求）、父 Session、Project、基础 commit 和 reviewed HEAD。改提示词或规则不会重写运行中的 Task；之后的回合和新派发使用新文本（`src/dispatch.js:378-398`、`src/review.js:95-131`、`src/continue.js:266-362`）。

Git 动作执行时会重新检查 Task 和 checkout；HEAD 移动、分支变化、目标脏或有新提交时停止动作，不使用过期审查（`src/git-actions.js:662-677`、`src/merge.js:76-99`）。

## 不完成时

无法完成的 Task 记录 `failed`、`review-required` 或 `delivery-blocked`；Worker 回合失败时 `failure` 保存 `turn/end` 的错误消息与错误码并随状态通知交给 Router，用户主动停止的 Task 记录 `cancelled` 并清空 `failure`，worker 被中断且名额释放，面板按失败显示。`continue_worker` 继续执行失败任务并推进到运行中、审查、交付或完成时清除旧 `failure`，面板和状态视图也只在当前仍映射为失败状态时返回失败原因，因此失败后继续并完成的任务不再显示失败。面板显示对应状态，由用户决定下一步（`index.js:448-525`、`src/worker-stop.js`）。失联的 `starting`、`running` 或 `resuming` 不需要人工清理：超过 2 分钟没有活着的 Worker Session 后，插件启动和下一次 `pumpWorkers` 会读 Review、分支与 Worktree HEAD 后落为 `awaiting-merge` 或 `failed`，并释放并发名额；记录由仍存活的另一插件进程拥有时回收和启动都会跳过（`src/launch-queue.js:54-134`、`index.js:520-521`）。

无法继续的 Worker 报告 `BLOCKED`：具体阻塞、已经尝试的内容、需要人提供的一个决定或资源。工作未完成但可继续的报告 `INCOMPLETE` 并说明剩下什么（`src/worker-prompt.js:13-17`）。
