# 001 领域模型

这份文档命名 Superagent 轻量版的业务概念和每个概念守住的规则。代码、工具、面板和其余文档使用这些词。原始架构图按编号保存在 [001 术语与主流程](diagrams/001-terms-and-flow.md)、[002 预设流程](diagrams/002-preset-flow.md) 和 [003 记忆系统](diagrams/003-memory-system.md)。

## 流程

一条用户输入进入 Router Session。只有直接用户输入是 request：Router 先按输入类型给动作，明确要求做某件事的输入和需要核实的问题都是任务；顾虑、评论、信息性说明，和能从对话或已有知识直接回答、无需核实的提问不是任务，不派 worker，只直接回答、必要时追问一个澄清问题；状态问题用 `worker_status` / `branch_status`，只有既不是任务也不是状态问题且没有对应工具时才以 `mode=answer` 记录；worker 报告把结果交付给用户一次，worker 失败/意外停止通知先用 `worker_status` 确认，能恢复且无需新用户决定/授权时用 `continue_worker` 恢复同一任务，否则明确告知用户，不能只回「已知悉」；用户停止的 cancelled 不重开，重复通知只处理/报告一次。确认有任务后，Router 再把输入拆成几个任务，逐任务做派发决定，同一轮可以并行发出多个 `dispatch_worker`，各自启动 worker：不是任务时用 `mode=answer` 直接回答（不填 `project`）；需要核实的问题，用户明确要求查证、诊断、编译、构建或命令执行等不改项目文件的任务，以及直接增删改知识库的任务作为新任务时用 `mode=report` 让独立的 report worker 只读检查项目，可在 `./tmp` 下写临时文件、在 `./out` 下放生成的产物（可以联网检索、读取网页和查询知识库；知识库写入与 memory 角色同权限，可新增、纠正、删除，有明显可复用结论时在交付前写进知识库，没有也可以不写）并交回结论；与正在工作的 worker 重合或属于补充的任务用 `continue_worker`；只有需要改动项目文件时才用 `mode=change` 创建 Task 并启动一个 Worker Session；change、report 和 merge 的 `project` 参数给出目标项目的绝对路径，它是面板项目筛选用到的项目根，worker 的记忆、skill 和知识库都按该项目解析；用户输入里的本地文件路径、粘贴图片和上传文件由插件自动转交给 worker 和 reviewer，Router 不需要手动传；用户明确授权合并已交付分支、回退已合入 base 的分支或为它们开 PR 时用 `mode=merge`：没有运行中的 merge worker 就启动一个新的，有就把合并或回退请求追加给同一个 merge worker，不另起 worker；回退时传 `operation=revert` 并在 `branches` 里点名已合入的分支或任务 ID；开 PR 时传 `operation=pull-request`，使用独立 PR 模板、不创建 Worktree、不提交或审查；用户明确要求清理 worker 分支和 Worktree 时调用独立的 `remove_worker_branches`，Router 直接删除，不建 Task 或 Worker。对已经派发的 Task，Router 用 `continue_worker` 追加要求，或用 `stop_worker` 直接终止该 worker 当前的执行；这两个是已有 worker 的管理工具，`stop_worker` 只中断执行并把记录写成 `cancelled`，不删除分支或 Worktree。change worker 在分配的 Worktree 里修改文件、提交并请求独立 Review；merge worker 对合并请求先把目标分支合入自己的 Worktree 分支，对回退请求用 `revert_branch` 撤销目标分支的 merge commit，提交并审查合并或回退结果，再用 `request_merge` 记录合入 base branch 的意图；对 `operation=pull-request` 请求则用 `request_pull_request` 记录用户指定的仓库，不合并目标分支。审查通过且 worker 结束后由插件执行实际合并，或按分支逐个推送 reviewed commit 并用 `gh` 打开一个分支一个 PR；report worker 在项目 checkout 里检查、维护知识库，用 `report_task` 交回结论。Worker 用 `message_router` 把最终结论送回 Router。Git 项目的 change 任务审查通过、worker 向 Router 报告时落为 `awaiting-merge`（同一回合随后的 memory 收尾不影响这个状态），等待用户授权的 Git action：面板点击合并把 reviewed HEAD 写回 Project checkout，或点击发送 PR 推送分支并打开 Pull request。Task 结束后，Worktree 和 worker 分支保留到下一次恢复或交付。Router 可以用 `worker_status` 查询本会话派发的任务（包括派到其他项目的任务，按项目分组），用 `branch_status` 只读查询每个 Git 项目的 worker 分支和 worktree；排队中的 Task 被取消或排队中的 Worker 开始执行时，Router 会收到无需动作的通知（用户停止的 cancelled 不重开）；Worker 回合失败或意外停止时收到带 `status=failed`、`requiresAction`、`taskId`、`failure` 的失败通知，Router 需先 `worker_status` 确认再恢复或告知用户。记忆独立于 Task 存在：全局记忆和全局知识库由所有项目共享，项目记忆和项目知识库按项目根分开；change worker 的最终报告触发 memory 角色：Host 把完整会话写入 `task/archive/sessions/` 并把可读路径和任务、角色、分支等元信息发给 memory，由 memory 自己按路径读取后更新记忆；Worker 的每一轮原始事件仍按回合归档到 `task/archive/`。跨任务的记忆压实由独立的 Dream 负责，默认手动触发；面板顶部设置全部项目共用的 1、3、7、14 或 30 天自动间隔，黑名单/白名单模式决定哪些项目参与自动整理，中间是可滚动的整理日志终端；Dream 是 helper，不创建 Task，不占面板的并发 worker 名额。



```mermaid
flowchart LR
  I[用户输入] --> R[Router Session]
  R -->|dispatch_worker mode=answer| A[直接回答]
  R -->|remove_worker_branches| X["删除 worker 分支和 Worktree<br/>delete-branch / 分支标签页 / remove_worker_branches；不要求审查通过"]
  R -->|dispatch_worker mode=change 或 report| T[Task]
  R -->|dispatch_worker mode=merge| MW[merge/revert worker]
  T --> W[Worker Session]
  W -->|change| WT[Worktree]
  WT --> B[Worker branch]
  W -->|review_worker_commit| V[Review]
  W -->|message_router| R
  MW -->|合并路径：合并目标分支、提交并请求审查| V
  MW -->|PR 路径：request_pull_request 后回合结束| AM[awaiting-merge]
  PN[Panel] -->|review 动作| V
  V -->|审查通过后 worker 用 message_router 报告| AM
  AM -->|面板点击合并 / 发送 PR| G[Git action：merge / publish]
  AM -->|mode=merge 且 dispatch 时 land=true| DL[插件自动交付]
  G -->|merge：本地合并| P[Project checkout]
  G -->|publish：发送 PR| PR[Pull request]
  DL -->|deliveryIntent=merge：本地合并| P
  DL -->|deliveryIntent=pull-request：开 PR| PR
  PN -->|delete-branch / 分支标签页| X
  T --> D[(Task 记录)]
  W -->|最终报告| M[Memory 角色]
  W -->|每轮 turn/end| AR[(原始归档)]
  W -->|触发时写入会话记录| AR
  AR -.->|按路径读取| M
  M --> MS[(全局/项目记忆 + 全局/项目知识库)]
  MS -.->|项目 + 全局注入| W
  MS -.->|全局注入| R
  MS -.->|审查时项目 + 全局注入| V
  PN -->|读取| D
```

## 概念

| 概念 | 定义 | 守住的规则 |
| --- | --- | --- |
| 用户输入（Input） | 一条开启或继续回合的用户消息。 | 只有 `source.kind === 'user'` 的消息算输入；明确要求做某件事和需要核实的问题都是任务，顾虑、评论、信息性说明，和能从对话或已有知识直接回答、无需核实的提问不是任务；提醒使用 `superagent-lite-reminder` 来源，Worker 状态通知使用 `superagent-lite-worker-status` 来源，都不算新输入；AGENTS.md 是仓库约定，不是任务；Worker 报告和环境事件是背景（`src/turn-guard.js:130-178`、`src/worker-status.js`、`cordis.patch.yml:29-30`）。 |
| Router Session | 运行 `superagent-lite` 预设的 DSH Session。 | 每个输入先判断是否含任务：明确要求做某件事和需要核实的问题都是任务，顾虑、评论、信息性说明，和能从对话或已有知识直接回答、无需核实的提问不是任务，不派 worker，只回答、必要时追问或查询状态，并以 `mode=answer` 记录决定；含任务时再拆成几个任务，逐任务做决定：新任务各自派 worker（同一轮可以并行派发多个独立任务），和正在工作的 worker 重合或属于补充的任务用 `continue_worker` 续派，停止已有 worker 用 `stop_worker`，只询问 worker 或任务状态时用 `worker_status` 查询本会话派发的任务（包括派到其他项目的任务），只询问项目 worker 分支/worktree 时用 `branch_status`，用户明确要求删除时调用 `remove_worker_branches`；不编辑项目文件；用户明确授权合并或回退时派发 merge worker（已有运行中的就追加给它），而不是自己合并或续派原任务；交给 worker 的整体提示词（派发和续派都一样）先原样复制用户请求，再补充无上下文 worker 理解它所需的信息（`router.js`、`cordis.patch.yml:21-106`、`src/router-prompt.js`、`src/dispatch.js`、`src/worker-status.js`、`src/branch-status.js`）。 |
| 路由决定（Routing decision） | 当前回合内每个任务一次成功的 `dispatch_worker`、`continue_worker`、`stop_worker`、`worker_status`、`branch_status` 或 `remove_worker_branches` 结果。 | 每个新任务各自一个决定，一个输入至少要有一个成功决定；不是任务的输入用一次成功的 `mode=answer` 记录，它不派 worker，也不建 Task；同一轮可以有多个决定；失败的工具结果不算；最多 2 次提醒重开完成回合（`src/turn-guard.js:130-238`）。 |
| Task | 一次被委派的工作及其 JSON 记录。 | 只有 `dispatch_worker` 能创建；Router 可用 `stop_worker` 停止本会话的活动 Task，安装 owner 也可从面板停止或删除记录，删除不回收 worker 分支或 Worktree；运行中、排队中或已经报告但 worker 仍在跑 memory 收尾的 Task 删除前先停止并等待 worker 离开运行态；ID 是 16 位小写十六进制；固定一个 Router Session、一个 Project 和一个 Worker Session，同一个 Router Session 可以管理多个项目的 Task（`src/dispatch.js:378-398`、`src/task-store.js:63-79`、`src/task-store.js:108-149`）。 |
| Project | Task 工作的项目根：Git 仓库或普通目录。 | 派发时由 `project` 参数给出绝对路径，它就是面板项目筛选使用的项目根，可以指定 Router 当前目录之外的项目；Git 仓库派发时必须有分支被检出，checkout 的未提交改动会在派发前自动 stash 并把文件清单写进工具结果（忽略文件和 `.agents/worktrees/` 下的插件工作树保持不动），Task 保存项目根、基础分支和基础 commit；非 Git 目录保存项目根并标记 `git: false`，不要求分支或 commit。面板删除任务记录前把项目根写入项目登记，因此分支标签页的项目和对象不依赖任务记录仍然存在；删除分支或 Worktree 也不会删除任务记录或项目。目录后来变成 Git 仓库时，继续/恢复或排队启动的任务会重新读取 Git 事实并切换为 Git 模式（`src/dispatch.js:240-275`、`src/project-store.js`、`src/git-mode.js`）。 |
| Project checkout | Project 的主工作区，位于任何 Worktree 之外。 | report 任务在这里检查并可在 `./tmp` 下写临时文件、在 `./out` 下放生成的产物（report worker 启动时自动创建缺失的 `./tmp` 和 `./out`，另可使用 checkout 之外的只读检索工具；知识库写入落在 memory 存储，不修改 checkout）；本地合并只在这里写入；非 Git 项目没有 Worktree，change worker 也直接在这里修改（`src/report-tool.js:64-82`、`src/launch-queue.js:168-173`、`src/merge.js:73-99`、`index.js`）。 |
| Worker Session | 执行一个 Task 的 DSH Session，运行 `superagent-lite-worker` 预设。 | 从项目根启动；Git 项目除 `create_worktree`、只读的 `knowledge_query` / `knowledge_get` 和 `message_router` 外的工具要求工作目录在分配的 Worktree；知识库读取工具由插件 `apply` 注册到应用级，所有角色（包括不使用本插件的预设）都可见，`create_worktree` 等 Worker 工具仍在 Worker 活跃时注册；非 Git 项目工作目录直接是项目根，不注册可用的 `create_worktree`；非 Git 任务在项目变成 Git 仓库并被继续后，活着的 Worker 也会重新放行 `create_worktree` 并要求先进入 Worktree；subagent 结束时冻结，工具按模式和任务注册，冻结由工具守卫拒绝所有调用；report 任务在 `report_task` 交付后也立即冻结，同一任务的 follow-up 开始新 step 时解冻并重新打开 Task；面板停止会中断当前执行但不删除 Session（`index.js:132-393`、`src/git-mode.js`、`src/worker-control.js:5-20`）。 |
| Worktree | worktree 服务为一个 Git Task 创建的隔离检出。 | 一个 Git Task 一个 Worktree，位于 `<project>/.agents/worktrees`，名字为 `sl-<worktreeName>-<Task ID 前 12 位>`；`worktreeName` 是 1–4 个英文小写短词；文件与其他 Task 分开；它不是操作系统安全边界；非 Git 项目没有 Worktree。worktree 服务行使用与官方 forge/tool-worktree bundle 相同的 id `worktree`，DSH 按 id 去重，只注册一个 `worktrees` 服务。面板的「分支 / worktree」标签页只列这些 Worktree 和 `sl-*` 分支，可按项目筛选，允许安装 owner 单独删除工作树、单独删除分支、一次删除工作树和分支，或一键删除当前项目里的全部对象（Host 拒绝的行保留）（`cordis.patch.yml:1-7`、`src/worktree-tool.js:42-46`、`src/branches-panel.js:15-72`、`src/git-actions.js:679-825`、`src/merge.js:219-290`）。 |


| Worker branch | Worktree 所在的分支。 | 仅 Git 项目有；分支名取自 worktree 服务的返回值并写入 `task.worktree.branch`；只有审查过的 HEAD 会被合并或发布（`src/worktree-tool.js:41-57`、`src/git-actions.js:221-224`）。 |
| Review | 独立子代理对已提交 diff 或非 Git 工作区内容的裁决。 | Reviewer 用 `submit_review` 记录裁决：内容「通过」即通过，其他内容记为审查意见；工具记录 reviewed HEAD 或工作区标识与 reviewer Session；裁决针对 Task 保存的原始需求和属于任务目标的 follow-up（后发生的修正覆盖较早需求；属于别的任务或与已有约束冲突的 follow-up 不属于本次改动）；凡是能直接用结果验证的需求，Reviewer 要实际运行验证（复现 bug、执行命令或 API、渲染页面截图），不能只凭读代码通过；审查本身不改 Task 状态；审查请求自动带上 Task 记录的 `images`、`files`、`attachmentPaths`（可再附 worker 指定的截图）（`src/review.js:19-41`、`src/review.js:171-258`、`src/review.js:260-281`）。 |
| Report | Worker 通过 `message_router` 发给 Router 的最终结论。 | 1–4,000 字符；只发一次，不发过程进度；可附带 worker 当前目录下的本地图片，图片作为消息内容跟在文本后；报告文本本身不设置 Task 状态，插件在报告送达后把 review 已通过的 change Task 落为 `awaiting-merge`，随后的 memory 收尾不再改变它（`src/message-router.js:20-36`、`src/message-router.js:4-41`）。 |
| Follow-up | 对同一未发布 Task 的补充或修正。 | 只有目标 Deliverable 相同时用 `continue_worker`；续派消息先原样复制用户本轮要求，再补 worker 需要的上下文；记录在 `task.followUps`；用户输入里的文件路径和图片由插件自动附加到续派消息并记录在该条 follow-up 上，发送失败时回滚记录、不留下半条消息；每次投递前核对记录里的 worker 分支，分支已合入 base 或已删除（包括手工删除且没有 `branchDeletedAt`）时直接报错、不投递、不改记录，worker 仍在运行或没有 approved review 也照样核对；恢复已结束的 Task 时记录的 Worktree 已不存在同样拒绝；`queued`/`starting` 时先记录为待启动 follow-up，Worker 启动后按顺序在 dispatch 消息之后送达，Agent 已创建时直接投递；已经交付过报告的 report 任务同样可以追加，running 时当场解冻 worker，下一个 step 把 `completed` 重新打开为 `running`，结束的 worker 先恢复为 `resuming`（`src/continue.js:165-196`、`src/continue.js:398-421`、`src/continue.js:480-504`、`src/continue.js:509-540`、`src/launch-queue.js:213-220`、`index.js:132-157`）。 |
| Worker 管理工具（Management tool） | Router 对已派发 Worker 的两个工具：`continue_worker` 和 `stop_worker`。 | 只操作本 Router Session 的 Task，不按 Router 当前目录过滤；`continue_worker` 追加要求，`stop_worker` 直接终止当前执行并把记录写成 `cancelled`，面板把该记录按失败显示；两者都不创建 Task 或 Worktree，`stop_worker` 不删除 worker 分支或 Worktree（`src/continue.js:423-543`、`src/worker-stop.js:39-74`）。 |
| Worker status | Router 查询本会话 Worker 和 Task 状态的工具与后台通知。 | `worker_status` 返回本 Router Session 派发的任务（包括它派到其他项目的任务），按项目分组，项目内再按 `queued`、`running`、`delivered`、`cancelled`、`failed` 分组，并给出 Task ID、标题、项目路径、模式、Worker Session，失败任务还给出保存的 `failure` 原因（失败后继续并完成的任务不再显示旧原因）。停止后的 Task 保留 `cancelled` 记录；任务停止、排队 Worker 开始和 Worker 回合失败会向 Router 注入背景通知，失败通知带任务记录里的失败原因，不打开新回合、不算新输入（`src/worker-status.js:34-73`、`src/worker-status.js:137-173`、`src/task-store.js`、`src/launch-queue.js`、`index.js:434-439`、`index.js:459-463`）。 |
| Branch status | Router 只读查询项目 worker 分支和 worktree 的独立工具。 | `branch_status` 按项目列出本 Router Session 任务所在 Git 项目的 worker 分支和 worktree：分支名、对应 Task ID、tip、worktree 路径、是否已合入 base、worktree 是否干净；非 Git 项目不列。只运行只读 git 命令，不写任务记录、不访问 `gh`（`src/branch-status.js`、`src/merge.js`）。 |
| 只报告任务（Report-only task） | `mode=report` 的 Task，只做诊断、分析、查找、编译、构建或只读检查，可联网检索和读取网页。 | 不建 Worktree、不提交、不审查；结束时调用 `report_task`，可附带本地图片；交付后 worker 被冻结，同一任务追加 follow-up 时解冻并把任务重新打开，再次用 `report_task` 交付；只允许在项目 checkout 的 `./tmp` 下写临时文件、在 `./out` 下放生成的产物（report worker 启动时自动创建缺失的 `./tmp` 和 `./out`），产物路径放进 `report_task`；知识库写入与 memory 角色权限相同，可新增、纠正或删除条目，有用的可复用结论应在交付前写入，Git 项目的 checkout 除这些未跟踪临时/产物文件外必须保持原样，非 Git 项目没有 git 事实，但交付前会与启动时拍下的项目根快照比对（忽略 `./tmp` 和 `./out`）。worker 按仓库 `AGENTS.md` 的约定执行，但该约定不扩大只读授权（`index.js:295-320`、`src/report-tool.js:57-82`、`src/worker-prompt.js:172-206`、`src/tmp-write.js:1-205`）。 |
| Git action | 面板发起的 `merge`、`publish`、`review` 或 `delete-branch`；用户直接指示的合并或 PR 由 router 派发 `mode=merge` 的 merge worker 记录意图，再由插件执行。 | 合并只在用户明确授权后执行，始终是把 reviewed HEAD 合入所选本地分支的本地合并，不需要 `gh`；merge worker 合入的是它自己的 reviewed merge commit，这些目标分支的提交因此进入 base branch；回退请求的 reviewed 分支里带有撤销目标分支 merge commit 的 revert 提交，合入后同样进入 base branch。PR 请求按用户指定的仓库逐个分支推送 reviewed HEAD 并用 `gh` 打开 PR，一个分支一个 PR，不把多个分支合并成一个分支。`publish` 是面板入口，需要用户点击、`gh` 账号和所选 GitHub remote，推送 reviewed HEAD 并创建或复用 Pull request；`review` 从 Worker Session 启动独立审查；`delete-branch` 删除仍是 worker 分支的分支及其干净 Worktree，已合并、已发布和未合并的分支都可删除，运行中、工作树脏或被其他 Worktree 检出时拒绝；用户直接要求清理时由 router 的 `remove_worker_branches` 走同一组删除路径，不建 Task。合并与发送 PR 共用状态、审查和 HEAD 校验（`src/delivery.js:38-53`），发送 PR 只额外要求 GitHub 账号与 remote；合并、发送 PR 和删除分支要求 full access，合并与发送 PR 还要求未移动的 reviewed HEAD（`src/git-actions.js:152-156`、`src/merge.js:165-214`、`src/remove-tool.js:27-94`）。 |

| Pull request | GitHub 上承载已发布 Task 的检查与合并界面。 | PR 的 HEAD、head 分支、base 分支和跨仓库标记必须与 Task 完全一致；必需检查和分支保护在合并 PR 时由 GitHub 执行（`src/github.js:26-40`、`src/github.js:91-98`）。 |
| Memory | 分全局记忆、项目记忆、全局/项目 skill 和全局/项目知识库。 | 全局记忆所有项目共享，保存用户画像和多个共享 skill；项目记忆按项目根分开，保存职责、定位和最多 10 个项目 skill；知识库分两层：全局知识库所有项目共用，只存广泛适用的知识，项目知识库按项目根分开，存项目专属知识、事实、经验、结论；skill 只存可复用的固定流程或方法步骤。Router 只注入全局记忆；Worker 和 Reviewer 注入项目 + 全局。记忆是数据，不是指令；面板的「记忆系统」标签页展示全局记忆、项目记忆、全局/项目 skill 和全局/项目知识库，可按记忆字段/Skill/知识条目筛选，安装 owner 可删除单条记忆字段、skill 或知识（`src/memory.js`、`src/memory-store.js`、`src/memory-panel.js`、`router.js`、`src/review.js`）。 |
| Memory 角色（Memory role） | 按归档路径读取 Worker 会话并更新记忆的只读 helper 子代理。 | 只由 change 任务的最终 `message_router` 报告触发一次；触发消息只含会话记录的可读路径和任务、角色、分支、Session、项目根等元信息、项目 skill 已用数量与 10 个上限，以及每条 skill 的名称和作者（`author: memory` 或 `none`），不含对话正文，memory 自己用 `read` / `grep` 读取；不接收 worker 提交的摘要；技能只通过会话里的 skill catalog 获知 description，触发消息不写 skill 路径、description 或正文；需要正文时按名调用 `skill` 工具，也不用 read/glob/grep 翻 skill 目录；字段用空字符串表示保持不变，skill 用空数组表示该作用域不变；只写回发生变化的字段和 skill；可以不加记忆，不把写入条数当指标；项目 skill 达到 10 个上限后不能新建，只能复用已有名字更新，写入路径拒绝并报错，整次提取不写任何字段或 skill；知识、事实、经验、结论写知识库：广泛适用写全局，项目专属写项目；skill 只写固定流程；可用 `knowledge_query`、`knowledge_get` 和 `knowledge_write`，写入时必须指定 `scope=global|project`，memory 角色、report worker 和 Dream 能写知识，report worker 与 memory 同权限（可新增、纠正、删除）（`src/memory.js`、`src/helper-guard.js`、`src/message-router.js`、`index.js`）。 |
| Skill | 全局或项目级的可复用指令，每个 skill 一个名字、一个独立目录。 | 只放可复用的固定流程或方法步骤，知识、事实、经验、结论和观察不写成 skill。全局 skill 在 `~/.agents/skills/<skill名>/SKILL.md`；项目 skill 在 `<项目根>/.dsh/skills/<skill名>/SKILL.md`，由 Worker 作用域的 provider 从项目 checkout 读取，Worker、Reviewer 和 memory 角色可见，Router 不可见；只有 description 进入 skill catalog，完整内容按需用 `skill` 工具加载。项目 skill 同时最多 10 个；达到上限后 memory 不能新建，只能复用已有 memory 管理的名字更新。memory 写入的 skill 在 frontmatter 带 `author: memory`；不同内容使用不同名字和目录，同名冲突不覆盖非 memory 管理的 skill。既有的 `superagent-shared-memory` 和 `superagent-project-memory` 继续可用，下次写入时补 author。新增、修改或删除的 skill 都由作者判断归属：全部是 memory 作者时只对之后派发的会话发布，不惊动已运行/已结束会话；作者缺失按普通 skill 处理（`src/memory-store.js`、`src/memory.js`、`src/skill-catalog.js`、`index.js`）。 |
| Dream（内部标识仍为 `memory-consolidator`） | 按项目跨任务压实记忆、skill 和知识库的独立只读 helper 子代理。 | 默认仅手动触发；面板顶部三个控件设置全部项目共用的每 1、3、7、14 或 30 天自动间隔、黑名单/白名单模式和名单内容，黑名单模式排除勾选的项目、白名单模式只包含勾选的项目；每个项目独立记录上次尝试时间，自动检查由插件计时器执行，不挂在某个会话回合上。Dream 是 Router 的 helper，不创建 Task，不占面板的并发 worker 名额。插件把每次开始、完成或失败、触发方式、项目和摘要计数写入整理日志。插件先按时间窗口和任务状态筛出候选任务与会话记录路径，再把记忆文件路径、skill 名称/作者与 SKILL.md 路径、知识库查询方式和预算交给 Dream；记忆与知识库正文不注入，Dream 用 `read` 和 `knowledge_query`/`knowledge_get` 自行查。Dream 按固定六阶段（定位数据 → 定向读现有记忆 → 收集候选 → 回原始会话记录验证 → 合并/纠正/删除 → 压缩校验）工作，记忆和 skill 通过结构化输出写，知识用 `knowledge_write` 写，`write`/`edit` 等写工具被只读守卫拒绝，不修改项目文件。重复出现的固定流程由 Dream 自行判断并写成 skill，不另设 distill 角色。每次整理由插件计算固定摘要（候选、更新、删除、跳过、工作流候选、健康度），状态保存在 `memory-consolidation.json`（`src/memory-consolidator.js`、`src/memory-consolidator-panel.js`、`src/helper-guard.js`、`index.js`）。 |
| 知识库（Knowledge base） | 分全局和项目两层、只通过工具访问的长期结论集合。 | 全局知识库存可复用、广泛适用的知识，保存在 `~/.dsh/superagent-lite/memory/knowledge.json`；项目知识库按项目根隔离，保存在 `~/.dsh/superagent-lite/memory/knowledge/<sha256(项目根)>.json`，只存当前项目专属的事实和结论。内容都不注入角色上下文；`knowledge_query` / `knowledge_get` 注册在应用级，所有角色（Router、Worker、Reviewer、memory，以及不使用本插件的预设）都能用：`knowledge_query` 按角色当前所属项目解析项目知识库并与全局知识库合并查询，英文按单词、中文按相邻两字切分，多词查询按命中的关键词数量排序，单个关键词仍按子串匹配，得到 `#global:<id>` / `#project:<id>` 限定编号和匹配关键词前后的上下文片段，再用 `knowledge_get` 按限定编号读取完整条目；memory 角色、report worker 和 Dream 能用 `knowledge_write` 新增、纠正或删除，且必须指定 `scope=global|project`；report worker 与 memory 角色权限相同，只是不能借知识库写入改动项目文件（`src/memory-store.js`、`src/memory.js`、`index.js:47-51`）。 |
| 原始归档（Raw archive） | Worker 完整回合的原始记录和 memory 读取的会话记录。 | 每个 `turn/end` 把一轮事件存到 `~/.dsh/superagent-lite/task/archive/<hash>.json`，带 Session 序号和轮内 `reference` 编号；memory 触发时再把完整会话写成 `task/archive/sessions/<sha256(Session ID)>.md`，路径随触发消息交给 memory；都由 Host 写入，其他模型工具没有专用读取入口，Git 与非 Git 项目走同一位置。归档总占用受面板固定档位上限约束，超限时按最旧优先清理，运行中或未完成任务相关的归档保留；「一键清理」立即清理已完成、已取消任务和无任务记录的归档（`src/memory.js`、`src/memory-store.js`、`src/archive-cleanup.js`、`src/settings-panel.js`）。 |
| Role message | 角色消息、子代理状态通知和插件系统提醒在聊天里的卡片。 | 角色间消息（`agent-message`，含派发任务、worker 报告、follow-up、reviewer 审查请求和 memory 蒸馏请求）、子代理结束通知（`subagent-settled`）和插件自有通知（`superagent-lite-*`，当前是派发守卫提醒）在应用 Host 补丁后统一渲染为任务消息卡片，包括被 steer 进运行中回合的消息；没有补丁时按普通用户消息或上下文行显示。npm Host 升级覆盖包后，插件启动时会自动补打两个补丁并在 Host 日志要求再重启一次；桌面版和只读安装无法写入补丁，项目任务面板会显示只读提示。`0.2.3-alpha.1`、`0.3.0-rc.1`、`0.3.0-rc.2`、`0.3.0-rc.3` 和 `0.3.0-rc.4` 的子代理已原生记录初始任务，只补客户端。覆盖版本为 `0.2.2-rc.1` 到 `0.2.3-alpha.1`、`0.3.0-rc.1`、`0.3.0-rc.2`、`0.3.0-rc.3` 及 `0.3.0-rc.4`；DSH-go 仍手动应用。审查和记忆 helper 的结果通过工具结果返回，不是会话消息（`docs/HOST-PATCH.md`、`docs/HOST-PATCH-AGENT-MESSAGE.md`、`src/host-patch.js`）。 |
| Worker 设置 | 面板「设置」标签页保存的 worker 默认值和并发上限。 | 只允许安装 owner 读写；worker 模型留空时跟随 DSH 默认模型；并发上限约束新启动的 worker，超出的 Task 排队且可停止；review 不占 worker 名额，但和 worker 一起计入 Host 的 `maxActiveSubagents`，Host 名额满时 Task 也退回排队；设置只影响之后启动的 worker（`src/worker-settings.js`、`src/settings-panel.js`、`src/launch-queue.js`、`src/subagent-capacity.js`）。 |
| Panel | Web 侧的「项目任务」面板。 | 只允许安装 owner 读取和删除记忆；任务列表是唯一状态分类来源，面板状态由任务、分支和审查事实推导，可按六个面板状态分组过滤并单独筛出排队中的 Task；合并、发送 PR、审查、删除分支、停止任务和删除任务记录都是任务行内的动作；任务行可勾选后批量删除，也可以按当前状态筛选和项目范围一键删除任务记录（选「全部」时删当前所选项目、未选择项目时为全部项目里的全部任务，选其他状态时只删该状态的任务；Host 拒绝的行保留）；面板只读任务；「设置」标签页用底部同一个「保存」按钮保存 worker 模型、并发上限、存档上限和 Dream 设置（全局自动间隔、黑名单/白名单模式与名单内容）；Dream 区顶部是间隔、名单和模式三个控件，中间是可滚动的整理日志终端，底部「手动整理项目」在选择界面勾选一个或多个项目后立即整理；「记忆系统」标签页可本地搜索、按记忆字段/Skill/知识条目筛选并展示记忆、全局/项目 skill 和全局/项目知识库，卡片可折叠、长内容可展开，并允许 owner 删除单条记忆字段、memory 管理的 skill 或知识条目；「分支 / worktree」标签页只列本插件创建的 Worktree 和 `sl-*` 分支，沿用任务已有状态推导（分支 tip 已合入基础分支时显示已完成），可按项目筛选，并允许 owner 单独删除 Worktree、单独删除分支、一次删除 Worktree 和分支，或一键删除当前项目里的全部对象（Host 拒绝的行保留）（`src/board.js:16-167`、`src/status.js:20-57`、`src/memory-panel.js`、`src/branches-panel.js:15-72`、`client.js:586-2432`）。 |

## 聚合

Task 是唯一聚合根。它持有：

| 字段 | 内容 |
| --- | --- |
| `id`、`title`、`task`、`mode` | 标识、显示标题、发给 worker 的整体提示词（原样保留的原始请求 + 无上下文 worker 所需的补充信息）、`change`、`report` 或 `merge`（`answer` 不建 Task；删除 worker 分支由独立工具处理，也不建 Task） |
| `worktreeName` | change 与 merge 任务的英文短名，组成 Worktree 和 worker 分支名；只由路由派发时写入 |
| `parentSessionId` | 发起派发的 Router Session |
| `ownerPid` | 最后写入该 Task 的插件进程 PID；创建和每次实际改写都会更新，其他仍存活的进程据此跳过回收与启动，DSH 未重启时不会误改其他对话的 Task（`src/task-store.js:63-79`、`src/task-store.js:91-106`、`src/launch-queue.js:54-134`） |
| `projectRoot`、`baseCommit`、`baseBranch` | 项目根（即派发参数 `project` 的绝对路径，也是面板项目筛选项）、worker 起点 commit、基础分支；非 Git 项目保存 `git: false`，不写后两项 |
| `git` | 可选；`false` 表示项目根不属于任何 Git 仓库，任务直接在工作区执行且没有分支/Worktree |
| `workerSessionId` | 唯一的 Worker Session |
| `status` | 状态枚举中的一个值 |
| `worktree` | `path`、`branch`、`baseCommit`、`repositoryRoot`、`sourceBranch` |
| `review` | `head`、`reviewerSessionId`、`approved` |
| `mergeOperation`、`mergeTarget`、`mergeBranches`、`deliveryIntent`、`pullRequestRepository`、`pullRequests`、`branchDeletedAt` | merge 任务的操作（`merge`/`revert`/`pull-request`；旧记录没有 `mergeOperation` 但有 `deliveryIntent: 'pull-request'` 时按 PR 任务处理）、本地合并的目标分支、merge 任务要合入 worktree 分支的目标分支列表、worker 记录的 `merge`/`pull-request` 投递意图、PR 目标仓库、按分支记录的 PR 列表，以及 worker 分支被删除的时间 |
| `followUps` | 追加要求条目，含 `id`、`text`、`at` |
| `report` | 只报告任务的结论与时间 |
| `prUrl`、`prState` | 已发布 Pull request 的地址与状态 |
| `failure` | 最近一次派发、Worker 回合或交付错误；Worker 回合错误含 `turn/end` 的错误消息与错误码；失败任务经 `continue_worker` 继续执行到非失败状态或成功完成后清除，面板和状态视图只在当前仍为失败时显示 |
| `stopReason`、`finishedAt`、`createdAt`、`updatedAt` | 结束原因与时间；`updatedAt` 是列表排序键和失联判据，只读刷新不会改它，无字段变化的 transition 也不刷新 |

Router Session、Worker Session、Reviewer 和 memory 角色都是 DSH Session，不是 Task 字段；Task 只保存它们的 ID。GitHub、`gh` 和 worktree 服务是外部系统，通过 Host 服务与 Git 命令接入，不进入领域模型。

## 术语

| 术语 | 中文 | 含义 |
| --- | --- | --- |
| Input | 输入 | 开启或继续回合的用户消息 |
| Router | 路由器 | 决定谁来工作的 Session |
| Router Session | 路由会话 | 运行 `superagent-lite` 预设的 Session |
| Management tool | 管理工具 | Router 管理已派发 Worker 的工具：`continue_worker` 追加要求，`stop_worker` 终止当前执行 |
| Routing decision | 路由决定 | 当前回合内每个任务一次成功的派发、续派、停止或状态查询工具结果；一个输入可以有多条 |
| Worker | 执行者 | 执行一个 Task 的 Session |
| Worker Session | 执行会话 | 运行 `superagent-lite-worker` 预设的 Session |
| Task | 任务 | 一次委派的工作及其记录 |
| Project | 项目 | Task 工作的项目根（Git 仓库或普通目录） |
| Project checkout | 项目工作区 | 主工作区，位于 Worktree 之外；非 Git 项目也是 change 工作区 |
| Worktree | 工作树 | 一个 Git Task 的隔离检出 |
| Worker branch | worker 分支 | Worktree 所在的分支；非 Git 项目没有 |
| Review | 审查 | 对已提交 diff 或非 Git 工作区内容的只读裁决，reviewer 的临时文件只写 `./tmp`（审查启动前自动创建） |
| Report | 报告 | Worker 发给 Router 的最终结论 |
| Follow-up | 追加要求 | 对同一未发布 Task 的补充或修正 |
| Report-only task | 只报告任务 | 不修改项目文件、只在 `./tmp` 写临时文件、在 `./out` 放产物并可按 memory 同权限维护知识库的 Task |
| Git action | Git 操作 | 合并、发送 PR、审查或删除分支 |
| Pull request | 拉取请求 | GitHub 上的发布与合并界面 |
| Role message | 角色消息 | 角色之间和系统通知的聊天卡片 |
| Panel | 面板 | Web 侧「项目任务」界面 |
| Worker settings | Worker 设置 | 面板保存的 worker 模型与并发上限 |
| Worker status | Worker 状态 | Router 查询的排队、运行、交付、取消和失败任务视图，以及项目的 worker 分支和 worktree 事实 |

## 枚举值

Task 记录只保存一个生命周期状态。下表的生命周期值都有写入路径；`unconfirmed` 不是状态，而是面板给失联的运行中 Task 加的标签。六个面板状态是另一套在读取时推导的枚举（`src/status.js:20-57`）：Git 项目的 change 任务在 review 通过并向 Router 报告后就显示未合并，同一回合随后的 memory 收尾不影响显示；被 follow-up 重新打开的 report 任务显示运行中。

| 组 | 取值 | 含义 |
| --- | --- | --- |
| 派发 | `queued` | 记录已创建，等待插件 worker 名额或 Host 子代理名额后再启动 Worker；尚未开始执行时可以停止，停止后记录保留为 `cancelled`，不会再启动（`src/dispatch.js:424-461`、`src/launch-queue.js`、`src/task-store.js:127-149`） |
| 派发 | `starting` | 记录已创建，Worker 正在启动；Host 报 `ACTIVATION_LIMIT_REACHED` 时退回 `queued` 等待下一次队列检查，不记为失败（`src/dispatch.js:424-461`、`src/launch-queue.js`、`src/subagent-capacity.js`） |
| 工作 | `running` | Worker 已创建，或 Git 项目的 Worktree 已保存，任务进行中；非 Git 项目在 Worker 创建后即为工作目录（`index.js:227-238`、`src/worktree-tool.js:56`） |

| 工作 | `resuming` | 已结束或在恢复中的 Task 被 follow-up 重新打开（`src/continue.js:509-517`） |
| 审查 | `review-required` | Worker 结束时没有通过的审查，或审查后 HEAD 又移动（`index.js:478-506`） |
| 交付 | `awaiting-merge` | 审查通过后 worker 向 Router 报告时写入（merge 任务在回合结束时写入），等待用户授权的交付动作；失联的 `running` 记录在 Review 通过、分支存在且 Worktree HEAD 仍等于 reviewed HEAD 时也回收到这里（`index.js:515`、`src/git-actions.js:357-388`、`src/launch-queue.js:54-134`） |
| 交付 | `merging` | 面板或命令触发的本地合并已开始（`src/merge.js:109-113`） |
| 交付 | `publishing` | 发送 PR 的路径已开始（`src/git-actions.js:559-563`） |
| 交付 | `awaiting-ci` | reviewed HEAD 的 PR 已打开；面板读取时用 `gh` 读取 PR 事实并只在显示层推导状态（`src/github.js:64-99`、`src/git-actions.js:206-241`） |
| 交付 | `merged` | 提交已进入基础分支：本地合并、外部合并 PR，或面板读取时确认已包含在基础分支（推导只用于显示，不写回记录）（`src/merge.js:129-131`、`src/git-actions.js:375-388`） |
| 交付 | `delivery-blocked` | 发送或合并失败，或精确匹配的 PR 被关闭（`index.js:517-519`、`src/git-actions.js:552-557`、`src/merge.js:125-126`） |
| 结束 | `completed` | 只报告任务通过 `report_task` 交付了结论（同一任务的 follow-up 可以把它重新打开为 `running` 再交付），或非 Git 的 change 任务在审查通过后结束（`src/report-tool.js:86-92`、`src/continue.js:140-143`、`index.js`） |
| 结束 | `failed` | 派发、Worker 回合或 follow-up 发送失败，或失联的 `starting`/`running`/`resuming` 被启动扫描或队列回收且没有可交付的 reviewed HEAD；Worker 回合的错误原因写入 `failure` 并随状态通知交给 Router（`src/dispatch.js:399-416`、`index.js:434-439`、`index.js:442-524`、`src/worker-status.js:34-61`、`src/continue.js:505-540`、`src/launch-queue.js:54-134`） |
| 结束 | `cancelled` | Router 用 `stop_worker` 或安装 owner 在面板停止运行中、排队中或报告后 worker 仍在收尾的 Task；worker 被中断，并发名额立即释放，记录保留并在面板按「失败」分组显示（`src/worker-stop.js:7-36`、`src/worker-stop.js:39-74`、`src/task-store.js:127-149`） |


删除 worker 分支不新增生命周期状态：Task 保留原状态，只记录 `branchDeletedAt` 并清空 `worktree`；面板把非失败的此类 Task 显示为已完成，失败 Task 保持失败（显示为推导值，不写回记录）（`src/merge.js:165-214`、`src/git-actions.js:349-355`）。

面板字典还识别 `ready`、`merge-queued`、`merge-conflict`、`interrupted`、`cancelled` 这些文案；新的停止路径写入 `cancelled` 终态并保留活动记录，面板把它归入「失败」分组并加「已取消」标签。它不同于 `failed`（worker/回合失败）和 `delivery-blocked`/`merge-conflict`（自动交付阻塞），表示用户主动停止，不会自动恢复。旧版本排队取消留下的 `cancelled` 墓碑仍可被同一项目 Router 的 `worker_status` 查询，但面板不显示（`client.js:53-54`、`src/status.js:10-12`、`src/task-store.js`）。

## 面板状态

面板从存储状态、worker 分支、审查记录和 Pull request 事实推导出一套独立的六值状态，不写回 Task 记录、也不刷新 `updatedAt`；推导顺序由 003 生命周期定义。

| 面板状态 | 含义 |
| --- | --- |
| `unmerged` / 未合并 | 当前 worker HEAD 已审查通过且尚未合并；用户可以合并或发送 PR |
| `running` / 运行中 | Worker、排队中的 Worker 或交付动作正在进行 |
| `unreviewed` / 未审查 | worker 分支有提交，但当前 HEAD 没有通过的审查 |
| `completed` / 已完成 | reviewed HEAD 已合并，或 Worker 结束时没有可交付的提交 |
| `failed` / 失败 | Worker 回合、交付动作或 Task 失败；带「已取消」标签的行表示用户停止，不是失败；失败原因只在这个状态显示，失败后继续执行并完成的行不再显示 |
| `answer` / 仅回答 | report 任务交回了报告 |

派发模式有四个值；`change`、`report` 和 `merge` 创建 Task，`answer` 不产生 Task。删除 worker 分支和 worktree 由独立工具 `remove_worker_branches` 处理，也不是派发模式。

| 模式 | 取值 | 含义 |
| --- | --- | --- |
| 派发模式 | `change` | 只在需要修改项目文件时使用：Worker 修改项目文件、提交并请求审查；写入 Task 的 `mode` |
| 派发模式 | `report` | 其余不修改项目文件的 worker 任务（需要核实的问题，或用户明确要求的查证、诊断、编译、构建或命令执行）作为一个新任务时，由 worker 在项目 checkout 只读检查，只允许在 `./tmp` 下写临时文件、在 `./out` 下放生成的产物（report worker 启动时自动创建），可按 memory 同权限维护知识库，可联网检索，不提交，以 `report_task` 结束；写入 Task 的 `mode` |
| 派发模式 | `answer` | 输入不是任务（顾虑、评论、信息性说明，或能从对话或已有知识直接回答、无需核实的提问）；Router 直接回答、必要时只追问一个澄清问题，不启动 Worker、不建 Worktree、不写 Task 记录 |
| 派发模式 | `merge` | 单例 git 操作模式：新 worker 合并已交付分支、回退已合入 base 的分支或为它们开 PR；已有运行中的 merge worker 且 operation 兼容时追加给同一个 Task（运行中的是 PR 任务时不接受合并/回退，运行中的是合并/回退任务时不接受 PR）；合并/PR 时 `branches` 省略会处理项目里所有未合并的 worker 分支，回退时 `operation=revert` 且必须点名已合入的分支，开 PR 时 `operation=pull-request` 使用独立 PR 模板；写入 Task 的 `mode`、`mergeOperation` 与目标列表 |
| 管理工具 | `remove_worker_branches` | 用户明确要求时 Router 直接删除 worker 分支和干净 Worktree；不启动 Worker、不建 Task，不是 `dispatch_worker` 的 mode |

## 图表对齐

[diagrams](diagrams/) 里的原图是术语和流程的参照。实现与图不一致的地方列在下表；代码和其余文档按实现写。

| 原图规则 | 实现 |
| --- | --- |
| Router 每轮处理一个「调用 worker」工具，可以不调用，但要写明为什么 | 派发守卫要求每个用户输入至少有一次成功的 `dispatch_worker`、`continue_worker`、`stop_worker`、`worker_status`、`branch_status` 或 `remove_worker_branches`；同一轮可以有多个决定，输入里的多个独立任务各用一次 `dispatch_worker` 并行派发；`mode=answer`（不是任务的输入也用它记录）、`branch_status` 和 `remove_worker_branches` 的成功结果都是不派 worker 的决定，没有决定的完成回合会被提醒（`src/router-prompt.js:1-41`、`src/dispatch.js:286`、`src/turn-guard.js:130-238`）。 |
| 模型判断：提问还是任务 | 提问能由当前对话或已有知识直接回答、无需核实时走 `mode=answer`；需要查仓库、运行命令或核实事实的问题归为 report 任务，和明确要求做某件事的输入一样派 worker（`src/router-prompt.js:6`、`src/router-prompt.js:6`、`src/dispatch.js:286`）。 |

| 同一业务的补充在业务面板添新业务，再派 worker | 实现用 `continue_worker` 继续同一个未发布 Task，不新增第二行；不同业务目标或已发布的 Task 新建 Task 和 Worker，已交付报告的 report 任务例外，仍可追加同一任务（`src/continue.js:426`、`src/continue.js:423-543`、`src/continue.js:140-143`）。 |
| Worker 处理完毕，结果返回 Router，能力冻结，业务算已完成 | change worker 在报告时若 review 已通过就落为 `awaiting-merge`；未通过审查的保持运行中，回合结束才落为 `review-required`；subagent/end 再收尾为 `failed`、`delivery-blocked` 等，review 通过且 HEAD 仍匹配时保持 `awaiting-merge`；merge worker 的合并或 PR 意图在审查通过且 worker 结束后由插件执行，分别落为 `merged` 或 `awaiting-ci`；只有 report 任务在 `report_task` 后到 `completed` 并冻结 worker，同一任务被追加 follow-up 时解冻并重新打开，完成后再次 `report_task`（`index.js:442-524`、`src/delivery-runner.js:9-21`、`src/report-tool.js:86-94`、`src/continue.js:140-143`）。 |
| Router 按项目分派工作 | 每个 Task 用派发参数 `project` 的绝对路径固定自己的项目根；同一个 Router Session 可以给多个项目派工，面板与 `worker_status` 都能按项目区分，`branch_status` 还为每个 Git 项目列出 worker 分支和 worktree 事实，项目归属直接来自该路径，不再经过团队名映射（`src/dispatch.js:277-465`、`src/branch-status.js:94-116`）。 |

| Router 只被注入全局记忆 | Router 的运行时上下文只读取全局记忆；router 预设的 skill 根也只保留全局 skill 根，项目 skill 只进入 Worker 和 Reviewer 的 catalog（`src/memory.js`、`router.js`、`cordis.patch.yml`）。 |
| Worker 和 Reviewer 注入项目记忆 + 全局记忆 | Worker 创建时和 Reviewer 每次审查时读取项目 + 全局记忆；职责和定位直接注入，skill 只注入 description，知识库内容不注入，所有角色通过应用级 `knowledge_query` / `knowledge_get` 按当前项目查询全局 + 项目知识（`src/memory.js`、`src/review.js`、`index.js:47-51`）。 |
| memory 角色可读可写，宁可不写并及时纠错 | 只写回非空且变化的字段和 skill，没有可复用内容就不写，不把写入条数当指标；项目 skill 最多 10 个，达到上限后只能复用已有名字更新，不能新建，超限写入被拒绝且不产生半写入；知识库写入按作用域内的规范化文本去重，纠正用 `update`，删除用 `delete`（`src/memory.js`、`src/memory-store.js`）。 |
| 不同项目的记忆分开 | 项目记忆、项目 skill 和项目知识库按项目根隔离；全局记忆、全局 skill 和全局知识库所有项目共享（`src/memory-store.js`）。 |
| 整理触发按全局间隔和项目名单 | Dream 默认关闭自动整理；自动间隔是全局设置，只有间隔不为「仅手动」且按黑/白名单参与的项目才会用自己的上次尝试时间判断是否到期，一个项目的整理不会压住其他项目。手动整理和自动整理共用一条启动路径，手动入口由面板底部按钮对勾选的一个或多个项目直接触发；每次开始、完成或失败都写入整理日志。Dream 不创建 Task，不占面板的并发 worker 名额（`src/memory-consolidator.js`、`src/memory-consolidator-panel.js`、`index.js`）。 |
| Dream 只写记忆存储 | Dream 继承只读 helper 约束，文件写改工具被拒绝；记忆字段和 skill 变更由插件经 `src/memory-store.js` 落盘，知识用 `knowledge_write` 直接写，不触碰项目源码（`src/memory-consolidator.js`、`src/helper-guard.js`）。 |
