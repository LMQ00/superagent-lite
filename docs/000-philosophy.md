# 000 原则

Superagent 轻量版把项目工作拆成一条固定链路：用户输入先在 Router Session 形成路由决定，项目改动只在 Worker Session 的 Worktree 里发生，交付对象是独立审查过的 commit。新功能必须说明它服务这条链路的哪一段、由谁写状态、改动落在哪个目录、审查与交付走哪条路径；有一项说不清就不加。

## 原则

| 原则 | 判定 |
| --- | --- |
| 每个任务一个路由决定 | 只有直接用户消息是 request。Router 先按输入类型给动作：用户输入里的明确要求做某件事和需要核实的问题都是任务；顾虑、评论、信息性说明，和能从对话或已有知识直接回答、无需核实的提问不是任务，不派 worker，直接回答、必要时只追问一个澄清问题；worker 报告把结果交付给用户一次；worker 失败/意外停止通知先用 `worker_status` 确认，能恢复且无需新用户决定/授权时用 `continue_worker` 恢复同一任务，否则明确告知用户发生了什么（不能只回「已知悉」，用户停止的 cancelled 不重开）；环境/时间/摘要可忽略，重复通知只处理/报告一次。状态问题用 `worker_status` / `branch_status`，只有既不是任务也不是状态问题且没有对应工具时才用 `mode=answer` 记录。确认是任务后，Router Session 在回答前为每个新任务调用一次 `dispatch_worker`、`continue_worker` 或 `stop_worker`；只询问 worker 或任务状态时调用 `worker_status`，只询问项目 worker 分支和 worktree 时调用 `branch_status`，用户明确要求删除 worker 分支和 worktree 时调用独立的 `remove_worker_branches`，这三种都不派发工作。`dispatch_worker` 必须写明 `mode=change`（只有需要改项目文件时才用）、`mode=report`（所有不改项目文件的 worker 任务：需要核实的问题，或明确要求查询、查证、编译、构建或命令执行，可写 `./tmp` 临时文件和 `./out` 产物，可联网检索；作为独立任务时单独派 worker）、`mode=answer`（输入不是任务时直接回答，如顾虑、评论、信息性说明或无需核实即可回答的问题；不派 worker，也不填 `project`）、`mode=merge`（单例 git 操作模式：新 worker 合并已交付分支、回退已合入 base 的分支或按用户要求逐个开 PR；用户只说合并或开 PR 而未点名分支时处理项目里所有未合并的 worker 分支，回退要填 `operation=revert` 并点名已合入的分支，开 PR 填 `operation=pull-request`；三种操作在 worker 触发消息里用独立模板）；change、report 和 merge 都要求 `project` 参数填写目标项目的绝对路径，它是面板项目筛选用到的项目根，可以指定 Router 当前目录之外的项目，并决定 worker 的项目记忆、skill 和知识库；把用户输入拆成几个任务：每个新任务单独派一个 worker，同一轮可以并行发出多个 `dispatch_worker` 并各自启动 worker；与正在工作的 worker 重合或属于补充、或失败后可恢复的任务用 `continue_worker` 交给同一个 worker，续派同样先原样复制用户请求再补上下文；`continue_worker` 和 `stop_worker` 是已有 worker 的管理工具，一个追加要求，一个直接终止当前执行。完成回合没有成功决定时，插件最多插入 2 次提醒；守卫区分路由决定工具与只读查询工具，用户任务回合不能被一次 `worker_status`/`branch_status` 抵销，失败通知触发单独的处置提醒（`cordis.patch.yml:25-32`、`src/dispatch.js:280-286`、`src/turn-guard.js:130-238`、`src/worker-status.js`、`src/branch-status.js`）。 |
| Router 不直接做项目工作 | 文件修改、命令执行和仓库检查发生在 Worker Session。Router 只派发、追问、停止或查询已派发任务的状态；`stop_worker` 只中断该任务的 worker，不写项目文件、不删除分支或 Worktree。用户授权合并、回退或开 PR 时，它派发 merge worker：没有运行中的 merge worker 就新建，有就把合并或回退请求追加给正在处理的那个，而不是续派原任务的 worker。唯一例外是用户明确要求的 `remove_worker_branches`：Router 直接走已有的分支删除路径清理 worker 分支和干净 Worktree，不创建 Task 或 Worker、不写项目文件（`cordis.patch.yml:21-106`、`src/remove-tool.js:27-94`、`src/remove-tool.js:106-145`）。 |
| 一个 Task 固定一组关系 | 一个 Task 属于一个 Router Session、一个 Project 和一个 Worker Session；Project 是派发时由 `project` 参数给出的绝对路径，也就是面板项目筛选用到的项目根。同一个 Router Session 可以派发到多个项目，每个 Task 仍只属于一个项目（`src/dispatch.js:378-398`、`src/task-store.js:63-83`）。 |
| 改动只落在分配的工作区 | Git 项目的 change worker 除 `create_worktree`、只读的 `knowledge_query` / `knowledge_get` 和用于上报 BLOCKED 的 `message_router` 外的工具只有在工作目录等于分配的 Worktree 时才放行（`index.js:295-320`）；非 Git 项目直接以项目根为工作区，不建 Worktree。报告任务在项目 checkout 内使用检查工具，也可使用 checkout 之外的只读检索工具，只允许在 `./tmp` 下写临时文件、在 `./out` 下放生成的产物（report worker 启动时自动创建缺失的 `./tmp` 和 `./out`），也可按 memory 同权限新增、纠正或删除知识库条目（写入落在 memory 存储，不改变 checkout），结束前除这些未跟踪临时/产物文件外不得改变 checkout；非 Git 项目在 `report_task` 交付前与启动时快照比对（忽略 `./tmp` 和 `./out`）；同项目其他任务在检查期间推进 base branch 时 HEAD 可以前进，历史被改写或切到不相关历史仍拒绝（`src/report-tool.js:64-82`、`src/tmp-write.js:1-205`、`src/launch-queue.js:168-173`）。 |

| 交付对象是审查过的 HEAD；非 Git 项目是审查过的工作区 | Git 项目的合并与发送 PR 都要求 `review.approved === true` 且分支 HEAD 等于 `review.head`（`src/delivery.js:38-53`）。非 Git 项目没有 commit，Review 记录工作区标识，审查通过即完成。Worker 的总结和面板状态都不构成交付许可。 |
| 附件与文件路径由代码转交 | 用户消息里的本地文件路径、粘贴图片和上传文件由插件从 Router 当前回合的用户消息提取：图片经 `ctx.attachments.imageHostPath` / `saveImage` 转成 Host 路径和 `{ type: 'image', attachment }` 块，其他路径写入 Task 的 `attachmentPaths`，文件和图片引用分别写入 `files`、`images`；它们随 worker 首条消息、续派消息和审查请求发送。Router 工具不再用 `images` 参数手动传；任务文本和记录不内联字节。接收方模型必须声明 image 输入才能收图片块，路径文本没有这个限制（`src/input-attachments.js:1-205`、`src/message-images.js:1-102`、`src/launch-queue.js:150-250`）。 |
| 记忆是数据，不是指令 | 全局记忆所有项目共享，项目记忆按项目根隔离；知识库分全局和项目两层，全局知识所有项目共享，项目知识按项目根隔离。Router 只注入全局记忆，Worker 和 Reviewer 注入项目 + 全局；技能只通过 catalog 注入 description，知识库内容不进入上下文、只通过应用级 `knowledge_query` / `knowledge_get` 查询，所有角色（包括不使用本插件的预设）都能访问；memory 角色是唯一写者，宁可不写、不把写入条数当指标，写入不重复、及时纠错，不能添加需求或授予权限（`src/memory.js`、`src/memory-store.js`）。 |
| 合并必须有人明确授权，并交给 merge worker | 落地授权以 Task 记录为唯一事实源：用户直接指示由 Router 记录 `land=true`，或用户在任务行点击合并；worker 不从 requirements 文本推断授权（`cordis.patch.yml:50`、`src/worker-prompt.js:147-259`）。用户直接指示的合并或回退请求由 router 派发 `mode=merge`：没有运行中的 merge worker 时新建 Task 并启动 worker；已有运行中的 merge worker 时只把新目标追加到同一个 Task，不另起 worker。merge worker 对合并请求先把目标分支合入自己的 worktree 分支，对回退请求用 `revert_branch` 撤销目标分支的 merge commit，审查合并或回退结果，再用 `request_merge` 记录意图；对 `operation=pull-request` 的请求用独立 PR 模板，调用 `request_pull_request` 记录仓库、不建 worktree、不提交或审查，也不合并目标分支；审查通过且 worker 结束后由插件执行合并或按分支逐个开 PR（`src/dispatch.js:24-275`、`src/merge-tool.js:1-178`、`src/pull-request.js:1-207`、`src/delivery-runner.js:1-21`）。面板行内合并是用户直接执行入口（`src/merge.js:74-153`、`src/git-actions.js:504-528`）。 |

## 对功能的约束

- **新工具落进已有阶段。** 派发、执行、审查、交付四段之外不加工具；`worker_status` 只读查询派发阶段产生的任务状态，`branch_status` 只读查询项目 worker 分支和 worktree 事实，`remove_worker_branches` 只执行用户明确要求的删除，`continue_worker` 和 `stop_worker` 只管理已派发的 worker（追加要求或终止当前执行），不新增阶段。一个工具只做一段内的事。
- **同一状态只有一个写者。** 存储状态由任务生命周期代码写；面板状态在读取时由任务、分支和审查事实推导（`src/status.js:20-57`），没有第二套状态系统（`src/board.js:140-159`）。
- **权限由代码判定。** 工具身份、任务归属、Worktree 路径、审查 HEAD、文件策略都在代码里检查，提示词只说明用法。
- **项目归属写在 Task 记录里。** 每个 Task 记录自己的 `projectRoot`，不设按 Router Session 绑定的项目配置。
- **交付失败不重试。** GitHub 写入失败或 PR 被关闭时，Task 停在 `delivery-blocked`，由人决定下一步（`src/git-actions.js:564-583`、`src/git-actions.js:552-557`）。
- **记忆不参与授权。** 记忆记录、skill 内容和知识库结果都是数据；它们不能改变派发、审查或交付规则（`src/memory.js`）。

## 对运维的责任

- **Router Session 的文件策略就是交付权限。** 合并、发送 PR、审查和删除分支都要求 `danger-full-access`；否则动作被拒绝（`src/git-actions.js:152-156`）。
- **账号由运维提供。** 发送 PR 使用本机 `gh` 的登录态，推送使用所选 remote 的 push URL（`src/github.js:1-100`、`src/git-actions.js:530-584`）。
- **运行记录要备份。** Task 在 `~/.dsh/superagent-lite/tasks/`，记忆在 `~/.dsh/superagent-lite/memory/`，归档在 `~/.dsh/superagent-lite/task/archive/`；升级前备份这些文件。
- **Worktree 要保留。** 合并和恢复依赖 worker 分支与 Worktree，因此本 bundle 的 `worktree` 服务行配置 `retainOnArchive: true`（`cordis.patch.yml:1-7`）；该行与官方 forge/tool-worktree bundle 共用 id `worktree`，DSH 按 id 去重，官方 bundle 的行排在 `dsh.profile.bundles` 后面时以该行的配置为准，需要固定保留策略可在 profile 的 `cordis.patch.yml` 给 `worktree` 行设置 `retainOnArchive: true`。
