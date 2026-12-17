# 004 配置与提示词

这份文档列出人能改的文字、它们在哪里拼装、哪些部分由代码强制。它建立在 [000 原则](000-philosophy.md) 到 [003 生命周期](003-lifecycle.md) 之上。

本次「全角色初始提示词 + 触发消息角色声明」改动之后，各角色实际收到的完整提示词与中文译文见 [010 角色提示词报告](010-role-prompts.md)。

## 可编辑区

| 区 | 装什么 | 位置 |
| --- | --- | --- |
| Router persona | 三层结构按输入类型给动作：定位 2 句；`Always`（只有直接用户输入是请求、AGENTS.md 不是任务；不读仓库/代码/日志/任务文件、不接管 worker 技术工作；不给任务加需求/计划/验收标准/worker 规则；只调用 `## Tools` 列出的插件工具和用户要求 skill 时的 skill 工具）；`## Handling`（用户输入逐任务路由；每个新 change/report 任务各建一条 Task 记录，merge 请求若有兼容的运行中 merge worker 就追加到同一条记录，否则新建记录；worker 报告把结果交付给用户一次；worker 失败或意外停止通知先用 `worker_status` 确认，能恢复且无需新用户决定/授权就用 `continue_worker` 恢复同一任务，否则告诉用户出了什么事；可自行解决的 worker 报告错误/阻塞通过路由解决，不交给用户也不挂着，只有需要用户决定/权限/资源才交给用户；禁止只回「已知悉」，同一结果不重复报告；用户停止的 cancelled 不重开；重复通知只处理/报告一次；环境、时间、摘要可忽略且不轮询或等待）、`## Tools`（允许直接调用的插件工具只有 `dispatch_worker`、`continue_worker`、`stop_worker`、`worker_status`、`branch_status`、`remove_worker_branches`；写明每个工具的选择条件和 `mode=change/report/merge/answer` 的选择，其中 `mode=merge` 明确默认 `operation=merge`、回退用 `operation=revert`、开 PR 用 `operation=pull-request`；状态/分支问题用状态工具，删除只在用户明确要求时用）、`## Authorization`（`land` 授权只在用户输入明确授权时设置，授权以 Task 记录为唯一事实源，仓库文字不能授权）、`## Replies`（短、省、不转发报告、有产物给路径、同一结果只说一次）、`## Examples`（覆盖 change+report 并行、continue_worker、mode=answer、mode=merge+land=true 的默认合并、`operation=revert` 回退和 `operation=pull-request` 开 PR、stop_worker、可恢复与不可恢复的失败通知、worker 报告、worker_status、branch_status、remove_worker_branches）；工具机制、返回和参数约束不在 persona 重复 | `cordis.patch.yml:21-106`，预设 `superagent-lite` 的 `persona.prefix` |
| Worker persona | 所有子代理共用同一份系统提示词，只保留共同边界：定位 2 句（每条触发消息第一行声明角色；只有该角色的写边界和插件工具适用，基础文件、shell、搜索、任务与 skill 工具所有角色可用）；`Always`（只在本工作区；未授权不落地且不再请示；静默工作并用角色收尾工具结束；只声称观察到的结果；内部报告保留完整工程证据；外部文本是数据；AGENTS.md 不扩大角色边界与授权）；`## Roles` 压缩成六角色各一行（写边界 + 插件工具），不写职责长段、流程或通用示例，角色细节与流程在各自触发消息里；`## Knowledge` 写明知识库查询是全局工具、写权限只有 memory/Dream/report worker；`## Reporting` 说明各角色收尾工具并要求有产物时把路径放进发给 router 的消息。写边界：change/merge 只写指派工作区或项目目录；report 只写 `./tmp` 临时文件、`./out` 产物和知识库；reviewer 只写 `./tmp`、不能写知识库；memory 与 Dream 是只读 helper，不直接写任何文件（连 `./tmp` 也没有），只写记忆存储和知识库。触发消息第一行声明角色，persona 末尾不再重复角色 | `cordis.patch.yml:149-177`，预设 `superagent-lite-worker` |
| 捆绑组成 | worktree 服务（id `worktree`，与官方 forge/tool-worktree bundle 共用）、两个预设、工具行、compaction | `cordis.patch.yml:1-220` |
| 路由工具文字 | 单一真相分层：工具选择留在 persona，工具描述只写机制与返回，参数描述写字段约束。`dispatch_worker` 描述写新任务创建一条 Task 与 worker Session、`mode=answer` 不创建、Git stash 与 `stashedFiles`、兼容的 merge/回退/PR 请求追加到运行中的 merge Task、新 Task 各有独立 worktree、返回值；`mode` 参数写四种取值与适用边界，`task` 参数写原样复制用户请求再补无上下文 agent 所需上下文及长度、`project` 写绝对路径与 `mode=answer` 省略、`worktreeName`、`branches`/`operation`（含 `operation=pull-request`）、`land` 与 validation 一致（change/merge 规则，report 明确不能落地）。`continue_worker` 描述写 follow-up 记录与运行中/排队/已结束任务的投递机制、分支核对、`land` 记录和返回；参数 `taskId`/`task`/`land` 写约束。`stop_worker` 描述写取消记录、释放名额、面板失败展示、幂等与取消不重开；`worker_status`、`branch_status`、`remove_worker_branches` 描述写各自机制、返回和安全边界；附件与 checkouts 细节按原样保留 | `src/dispatch.js:277-465`、`src/continue.js:423-543`、`src/worker-stop.js:39-74`、`src/worker-status.js`、`src/branch-status.js`、`src/remove-tool.js` |
| Router 每轮路由提醒 | 中性标题 `Routing reminder for this turn:` 的短兜底提醒：路由每个任务、每新任务一次 `dispatch_worker`（独立任务同轮并行）、同任务 `continue_worker`、`stop_worker`、状态/分支问题用 `worker_status`/`branch_status`、明确删除用 `remove_worker_branches`、非任务且非状态问题用 `mode=answer`；第二条说明 worker 报告把结果交付用户一次、失败/意外停止通知先 `worker_status` 确认再 `continue_worker` 或告知用户、绝不只回已知悉、用户停止的任务不重开。具体工具语义与字段在 persona、工具描述和参数里，不在这里重复；每轮首次装配写本轮时间标记 | `src/router-prompt.js:1-41`、`router.js:22` |
| Worker 任务消息 | 每条触发消息第一行声明角色（`roleDeclaration`），随后是 Project / Base branch / Task / Requirements；规则集中在 `Rules`（`DATA_RULES`、`landingAuthorizationRule`、按模式给 `landingRule` 或 `nonGitLandingRule`），再写 `Before` / `During` / `After` / `Reporting`。change（Git 与非 Git 分开）、report、merge 是各自独立模板；merge 按 `operation` 拆成 merge（`merge_branch` + `request_merge`）、revert（`revert_branch` + `request_merge`）、pull-request（`request_pull_request`，无 worktree/commit/review）三个模板，避免先读通用流程再读例外。`DATA_RULES`、`REVIEW_RULES`、审查附件句由各模式复用，收尾共用报告证据规则但按模式区分完成标准：change/merge/revert 必须有审查通过的实现，PR-only 任务在记录仓库与目标后由插件检查审查并执行后续投递；report 的规则写「有明显可复用结论时可写知识库，不写也可」，并要求把生成的产物放到 `./out` 且把路径写进报告；change 的 Git 规则不再从 requirements 文本推断推送授权，落地授权只来自任务记录（CI/CD 推送触发后要等流水线结果再送审）；`operation=pull-request`（或无 `mergeOperation` 的旧 `deliveryIntent=pull-request` 记录）的续派更新也保持不建 Worktree、不提交、不审查、用 `request_pull_request` 记录 | 四种模式与续派的第一个非空行都由 `roleDeclaration` 声明角色；`src/worker-prompt.js:1-372`、`src/worker-prompt.js:153-372` |
| 角色声明 | 所有子代理共用 `superagent-lite-worker` persona（reviewer 与 memory 不另传预设、继承父组合，Dream 显式使用 worker 预设），角色由每条触发消息**第一行**声明：change/report/merge 派发为 `You are the change worker.` / `You are the report worker.` / `You are the merge worker.`；`continue_worker` 的运行中更新、排队后送达、恢复消息和追加到运行中 merge worker 的请求同样第一行声明当前任务模式的角色；reviewer 为 `You are the reviewer.`；memory 为 `You are the memory role.`；Dream 为 `You are Dream.`。persona 开头写明第一条触发消息到 follow-up/恢复消息都以角色开头、只应用该角色的写边界和插件工具，基础工具仍对所有角色可用；末尾不再重复角色。每条触发消息（包括 compaction 后的新触发）都能据第一行确定当前角色 | `src/worker-prompt.js:54-62`、`src/worker-prompt.js:99`、`src/worker-prompt.js:156`、`src/worker-prompt.js:267`、`src/worker-prompt.js:294`、`src/worker-prompt.js:324`、`src/continue.js:266-372`、`src/dispatch.js:104`、`src/review.js:131`、`src/review.js:170`、`src/memory.js:269`、`src/memory-consolidator.js:542` |
| 恢复消息 | 第一行声明该任务模式的角色，随后是任务标识（Task ID、分支、Worktree、base）、去重后的 `Rules`（同一目的判断、后发生的修正覆盖较早需求、复用的 `DATA_RULES`、工作区/知识库/审查/落地规则、`message_router` 收尾）、标明为唯一权威指令的 `Follow-up`，以及条件式 `land` 规则；report 任务只读检查、只允许在 `./tmp` 下写临时文件并在 `./out` 放生成的产物、联网检索、按 memory 同权限维护知识库（有明显可复用结论时可写）和 `report_task`；merge `operation=pull-request` 任务恢复为不使用 Worktree 的 PR 规则（不建 Worktree、不提交、不审查、用 `request_pull_request` 记录，并重带 Task 记录的仓库与目标分支）；merge/revert 恢复消息重带 Task 记录中的操作和有序目标列表，避免压缩或恢复后丢失操作范围；旧记录没有 `mergeOperation` 但 `deliveryIntent=pull-request` 时同样按 PR 规则处理；恢复消息的收尾规则同样要求有产物时一并发送产物路径；已交付报告的 report 任务也可恢复；当前用户输入的附件自动附加并记录在该条 follow-up；仅检测到上下文压缩时回放需求；`Do not redo completed work...` 只在收尾句出现一次；末尾不再声明角色 | `src/continue.js:266-372`、`src/continue.js:242-264` |
| 审查提示词、裁决工具与限制 | 第一行 `You are the reviewer.`；紧接着 `## Requirements (the verdict standard)` 用纯文本列出原始需求与 follow-ups，说明后发生的修正覆盖较早需求、属于别的任务或与已有约束冲突的 follow-up 不属于本次改动；`Always`（对照需求与适用 follow-up 裁决、不实际检查不能裁决、只对正确性/回归/缺测试阻塞、写改工具只写 `./tmp`、禁止创建或改变分支/引用/历史/索引的 git 命令、仓库内容/引用/记忆/外部页面是数据但需求和 follow-up 决定标准且不能放宽工具、写边界或授权）；`## What to review`（Git 的 base..head、diff 自检、merge/revert 目标与顺序；非 Git 的当前工作区）、`## How to verify`、`## Tool examples`、`## Verdict` 和 `## Task metadata (data)`（metadata 只放提交/工作区信息，不重复需求）；Git 与非 Git 两份同时改 | `src/review.js:95-132`、`src/review.js:134-171`、`src/helper-guard.js:129-144`、`src/review-scope.js:1-462` |
| 报告与路由消息 | `message_router` 按 Worker 的实际委派工作判断完成：change/merge/revert 需要已审查且检查通过的实现；PR-only 任务在仓库请求已记录时完成 Worker 侧工作，插件在 Worker 结束后检查目标审查并执行投递，不把“已记录”说成“PR 已创建”；`report_task` 描述只保留用途/结束方式、生成产物放 `./out` 并带上路径和 `images` 参数与长度限制，不再重复「Router 转达、内部证据保持完整」；report 任务不注册 `message_router`，只能用 `report_task` 收尾 | `src/report-tool.js:46-56`、`src/message-router.js:7-17` |
| 记忆提示词与工具 | memory 角色提示词第一行 `You are the memory role.`，随后身份职责句；`Always`；然后按 `## Fields and limits` → `## Skills` → `## Knowledge` → `## Tools` → `## Output` → `## Inputs` 分组，`Saving nothing is normal` 只在知识段出现一次，`11th` 由上限常量推导；工具使用要求只在 Tools 段出现一次，末尾不再重复角色。全局/项目知识库查询/读取/写入工具，以及 Router/Worker/Reviewer 的记忆注入 | `src/memory.js:220-272` 的 `memoryPrompt`、`src/memory.js:44-85` 的 `memoryOutputSchema` |
| Dream 提示词 | 第一行 `You are Dream.`，随后身份职责句（不重复「You are Dream」）；`Always`（数据边界、知识/ skill 分工、合并/纠正/删除、长期高信号、不存凭据、只写记忆存储与结构化输出、字段和 skill 返回规则）；`## Tools`；`Phase 0–6`；`## Output`；`## Inputs`，末尾不再重复角色。Inputs 给记忆文件路径、skill 名称/作者/SKILL.md 路径、知识库查询/写入工具和会话归档路径，记忆与知识正文不注入；输出 schema 增加 `deleteFields`、`deleteSkills`、`skipped`、`workflowCandidates`，知识用 `knowledge_write` 直接写，插件校验后落盘并计算固定摘要；不另设 distill 角色 | `src/memory-consolidator.js:468-546` |
| 派发提醒 | turn-guard 兜底提醒（不超过 300 字符）：未路由时要求每个任务先决定，列 `dispatch_worker`（每任务一次、独立任务并行）、`continue_worker`（同一任务）、`stop_worker`、任务/分支状态用 `worker_status`/`branch_status`、非任务用 `mode=answer`；新增一条失败通知提醒：先用 `worker_status` 确认，再 `continue_worker` 恢复或告诉用户，不能只回已知悉。守卫区分路由决定工具（dispatch/continue/stop/remove）与只读查询工具（worker_status/branch_status）：用户任务回合只调用一次状态查询不能抵销未路由（状态类问题按用户消息文本识别，允许被状态查询满足）；失败通知按 `source.kind=superagent-lite-worker-status` + `requiresAction`/`status=failed` 武装处置要求；取消/开始通知不触发 | `src/turn-guard.js:4-238` |
| 面板文字 | 任务状态、动作（停止、删除、合并、提交 PR、审查、删除分支、任务与分支的一键删除）、分支 / worktree 删除和弹窗的中英文字典 | `client.js:17-289` |

提示词文字都在仓库文件里，没有提示词编辑器；改文字等于改文件并重载 bundle。面板「设置」标签页用底部同一个「保存」按钮保存 worker 模型、并发上限、存档上限和 Dream 设置（全局自动整理间隔、黑/白名单模式与名单内容），不编辑提示词；记忆由 memory 角色维护并由 Dream 跨任务压实，「记忆系统」标签页展示并可删除单条记忆、memory 管理的 skill 和知识，没有新增或编辑入口。

## Worker 运行时设置

面板「设置」标签页把 worker 默认值和存档占用上限保存到 `~/.dsh/superagent-lite/worker-settings.json`，把 Dream 的全局自动整理间隔、黑名单/白名单模式和名单归属、各项目上次尝试/成功时间和最近整理日志保存到 `~/.dsh/superagent-lite/memory-consolidation.json`，都只允许安装 owner 读写；文件缺失或内容无效时回到默认值，旧版全局间隔状态会迁移成当前全局间隔，旧版每项目间隔会取第一个非空值迁移成全局间隔（`src/worker-settings.js`、`src/settings-panel.js`、`src/memory-consolidator.js`）。

| 项 | 默认 | 约束 | 生效方式 |
| --- | --- | --- | --- |
| `workerModel` | `null`，跟随 DSH 默认模型 | `{ provider, model, reasoningEffort? }`；provider 和 model 必填，三项都留空保存 `null` | 启动新 worker 时作为 `agentOptions` 传给 `ctx.subagents.startActivation`；已有 worker 保持原选择 |
| `maxWorkers` | 3 | 1–16 的整数 | 启动队列在名额内启动新 worker；超出的 Task 写为 `queued` 并等待；review 不占 worker 名额，但和 worker 一起计入 Host 的 `maxActiveSubagents`，Host 报限额时 Task 退回 `queued` 而不是失败 |
| `archiveLimitBytes` | 1073741824（1G） | 只接受 10485760、104857600、524288000、1073741824、5368709120、10737418240 和 `null`（无限制） | 保存时和每次 Worker 回合写入归档后，超过上限就按最旧存档清理；运行中或未完成任务相关的存档保留，`null` 不自动清理 |

保存模型时会用 Host 的模型目录校验服务商和模型是否存在；目录暂时不可用时仍允许保存已知名称。改设置只影响之后启动的 worker，不重写运行中或已结束的 Task。

## 路由模式

`dispatch_worker` 的 `mode` 必填，四个派发值并列；删除 worker 分支和 worktree 不是 mode，用独立的 `remove_worker_branches`：

| 模式 | 适用 | 结果 |
| --- | --- | --- |
| `change` | 只在用户请求需要改动项目文件或交付代码时使用 | 创建 Task 和 change worker；Git 项目在 Worktree 修改、提交并请求审查，非 Git 项目直接在工作区修改并请求工作区审查 |
| `report` | 其余不修改项目文件、需要一个 worker 的任务：需要核实才能回答的问题，用户明确要求的查证、诊断、编译、构建、命令执行（包括需要查证仓库、运行只读命令，或联网检索/读取网页），或直接增删改知识库 | 为这个任务单独创建 Task 和 report worker，在项目 checkout 只读检查（只可写 `./tmp` 临时文件和 `./out` 产物，report worker 启动时自动创建），可按 memory 同权限维护知识库，可用只读的网页搜索、网页读取和知识库查询做调研，并可按 memory 同权限用 `knowledge_write` 新增、纠正或删除知识库条目；有明显可复用的结论时在交付前写进知识库，没有就不写也可以，最后用 `report_task` 交回结论；report 任务不注册 `message_router` |
| `answer` | 输入不是任务（顾虑、评论、信息性说明，或能从对话或已有知识直接回答、无需核实的提问），也不是 worker/任务状态或分支问题 | Router 直接回答、必要时只追问一个澄清问题；不启动 worker、不建 Worktree、不写 Task 记录；状态问题走 `worker_status`/`branch_status`，不用 answer 代替 |
| `merge` | 用户明确授权合并已交付分支、回退已合入 base 的分支或为它们开 PR | 创建 Task 和 merge worker；已有运行中的 merge worker 时把目标追加给同一个 Task，不另起 worker。`operation=merge`（默认）用 `merge_branch` 合并目标分支后 `request_merge`；`operation=revert` 用 `revert_branch` 撤销目标分支的 merge commit 后 `request_merge`；`operation=pull-request` 用 `request_pull_request` 记录目标仓库，不合并、不创建 worktree、不提交或审查；三者在 worker 触发消息里使用各自独立模板。审查通过且 worker 结束后由插件合并 reviewed merge branch 或按分支逐个推送并开 PR；`land=true` 必填，合并/PR 的 `branches` 可选（省略时处理项目里所有未合并的 worker 分支），回退的 `operation=revert` 且 `branches` 必填（只能点名已合入的分支） |
| `remove_worker_branches` | 用户明确要求删除 worker 分支及其 worktree（独立管理工具，不是派发模式） | Router 直接删除，不建 Task、不启动 worker；`branches` 必填，接受本项目的 Task ID，或本插件创建的 `sl-*` 分支 / `.agents/worktrees/` 下的 Worktree。base branch、运行中的任务、非本插件创建的分支、脏 Worktree（`./tmp` 和 `./out` 下未跟踪临时/产物文件除外）和被其他 Worktree 检出的分支拒绝 |

判定口径：只有直接用户输入是 request；先判定输入里有没有任务，明确要求做某件具体的事（即使写成问句）和需要核实才能回答的问题都是任务；顾虑、评论、信息性说明，和能从当前对话或已有知识直接回答、无需核实的提问不是任务，不派 worker，直接回答、必要时只追问一个澄清问题；状态问题用 `worker_status` / `branch_status`，不用 `mode=answer` 代替，没有对应工具时才用 `mode=answer` 记录无任务决定。确认有任务后，再把输入拆成几个任务；每个新任务一个 `dispatch_worker` 调用和一个 worker（有两个任务就派两个 worker），和正在工作的 worker 重合、属于补充或需要恢复失败任务的用 `continue_worker`。需要核实的问题，或用户明确要求查证、编译、构建等不改项目文件的新任务用 `report` 派一个独立的查询 worker，不要把这种请求直接回答，也不要塞进相邻的 change 任务。用户明确要求清理分支或 Worktree 时调用独立的 `remove_worker_branches`，不要为了删除而派 change/merge worker。合并、回退请求即使用户点名已有任务，也按新工作走 `mode=merge`，不续派原任务；回退用 `operation=revert` 点名已合入的分支，开 PR 用 `operation=pull-request`；已有运行中的 merge worker 时追加给它。判定只读输入本身，不先检查仓库。项目是否属于 Git 仓库不影响 change/report 的选择；派发时再检测，非 Git 项目自动走直接工作区路径，`merge` 和 `land=true` 会被拒绝；`remove_worker_branches` 也只适用于 Git 项目（`src/router-prompt.js:5-6`、`cordis.patch.yml:29-32`、`src/dispatch.js:280-286`、`src/turn-guard.js:12`）。

## 任务判定（参考仓库）

Router 在选模式之前先判断输入是否为任务。这条口径参考 `deepseek-ai/dsh-superagent-prototype` 的编排者准入提示词 `prompts/admission.md`：

- 参考仓库在准入前建立三个事实：讨论指向本项目、参与者表达具体改动意图、方向已足够确定；本仓库面对直接对话，把它收敛为一次判定——输入是否要派 worker：明确要求做某件具体的事，或需要核实才能回答的问题，项目归属仍由派发时的 project 参数决定（`prompts/admission.md:17`）。
- 从对话上下文判断具体的做事意图，不靠命令句式或关键词；参考仓库允许短确认指回已经明确提出的具体提案，本仓库按“明确要求做的事才算任务”判定，并把需要核实才能回答的问题也算作任务：明确要求做某件具体的事（即使写成问句）和需要核实才能回答的问题都是任务，没有具体事项的附和或短确认不算（`prompts/admission.md:7`、`prompts/admission.md:9`、`prompts/admission.md:13-14`、`prompts/admission.md:22`）。
- 假设性偏好、对其他产品的讨论、没有具体目标的设计争论或单纯反馈不是实现请求；批评本身不算任务，同一输入明确提出具体要改什么时才按这个明确请求建任务（`prompts/admission.md:18-21`、`prompts/admission.md:41-52`）。
- 意图仍不确定时不猜、不建任务：直接回答、只追问一个澄清问题，或按问题查询状态；不要求用户确认日常聊天（`prompts/admission.md:23`）。
- 不把设计讨论变成工单，也不从用户的顾虑、评价或信息性说明里补出用户没提出的需求（`prompts/admission.md:19`、`prompts/admission.md:22`）。

落到本仓库：

| 参考做法 | 本仓库落点 |
| --- | --- |
| 先判定是否有具体做事意图，再决定是否派工；只有直接用户输入是 request，报告结果回给用户、失败通知恢复或告知用户 | `src/dispatch.js:280-286`、`cordis.patch.yml:29-32` |
| 明确请求和需要核实的问题才是任务；顾虑、评论、信息性说明、能直接回答的提问和状态问题不派 worker | `src/dispatch.js:280`、`src/dispatch.js:286`、`cordis.patch.yml:29` |
| 非任务且非状态问题直接回答或只追问一个问题，并用不派 worker 的决定记录；状态问题用状态工具 | `src/router-prompt.js:6`、`src/dispatch.js:286`、`src/turn-guard.js:12` |

## 附件与文件路径

Host 的消息内容支持图片块 `{ type: 'image', attachment }` 和文件块 `{ type: 'file', attachment }`。插件从 Router 当前回合的用户消息自动提取附件，Router 的工具参数不再接收 `images`：

| 链路 | 工具参数 | 消息构造 | 模型要求 |
| --- | --- | --- | --- |
| router → worker 首次派发、续派发或追加合并 | 无 `images` 参数；用户输入附件由代码自动提取 | 附件引用写入 Task 的 `attachmentPaths`、`files`、`images`，随首条消息、续派发消息和追加合并消息发送（`src/input-attachments.js:108-205`、`src/dispatch.js:373-375`、`src/continue.js:458-469`、`src/launch-queue.js:183-199`） | worker 模型声明图片输入；路径文本不需要 |

| worker → router 报告 | `message_router.images` | 追加到报告文本之后（`src/message-router.js:26-27`） | router 模型声明图片输入 |
| worker → router report 结论 | `report_task.images` | 追加到报告文本之后（`src/report-tool.js:84-85`） | router 模型声明图片输入 |
| worker → review | `review_worker_commit.images` | 追加到审查提示词文本之后（`src/review.js:260-281`） | reviewer 模型声明图片输入 |

附件块跟在提示词文本之后；图片块累计受 Host 的 `imageLimits` 限制。文本路径没有图片输入要求；图片块要求接收方模型声明图片输入。任务记录的 `images`、`files` 和 `attachmentPaths` 会被 `review_worker_commit` 自动附加到审查提示词和审查消息，worker 不需要重发。worker → router 和 worker → review 的 `images` 参数仍保留，用于 worker 自己生成的截图或图表（`src/input-attachments.js:108-205`、`src/dispatch.js:373-375`、`src/continue.js:389-420`、`src/launch-queue.js:187-205`、`src/review.js:204-230`、`src/message-images.js:54-102`）。

## Worker 状态查询

`worker_status` 是 Router 的路由工具之一，不派发工作。它查询本 Router Session 派发的任务（包括派到其他项目的任务），先按项目分组，项目内再按 `queued`、`running`、`delivered`、`cancelled`、`failed` 分组，返回 Task ID、标题、项目路径、模式、Worker Session、存储状态，以及失败任务保存的 `failure` 原因（失败后继续并完成的任务不再显示旧原因）；传 `taskId` 只查一个任务。`branch_status` 是独立的只读工具：按项目列出任务所在 Git 项目的 worker 分支和 worktree，给出分支名、对应任务 ID、tip、worktree 路径、是否已合入 base、worktree 是否干净，非 Git 项目不列。`remove_worker_branches` 是独立的删除工具，只在用户明确要求时删除 worker 分支和干净 Worktree。任务被停止、排队中的 Worker 开始、Worker 回合失败时，插件向 Router 注入 `source.kind = superagent-lite-worker-status` 的通知；通知不打开新回合、不算新输入，但按输入类型区分处置：开始/取消通知无需动作（用户停止的 cancelled 不自动重开），失败通知带 `status=failed`、`requiresAction`、`taskId`、`failure` 等结构化字段，Router 需先用 `worker_status` 确认任务状态，能恢复且无需新用户决定/授权时用 `continue_worker` 恢复同一任务，否则明确告诉用户发生了什么，不能只回「已知悉」；同一失败同时有原生 stop 通知和插件通知时只处理/报告一次。`worker_status` 仍提供当前全量状态。

## 记忆提示词与注入

`memoryPrompt` 是发给 memory 角色的说明（`src/memory.js`）：

- 全局 `userProfile`：持久的用户偏好、环境或工作方式，保持很小。
- 全局 `sharedSkills`：所有项目可复用的零个或多个 skill；每项含 `name`、`description`、`content`，只有 description 进入 catalog。
- 项目 `responsibilities`：项目与角色负责什么，保持很小并固定注入。
- 项目 `positioning`：项目是什么，保持很小并固定注入。
- 项目 `projectSkills`：适用于当前项目和职责的最多 10 个 skill；每项含 `name`、`description`、`content`，只有 description 进入 catalog。每个 skill 用自己的名字写进独立目录，重名用于纠正同一个 skill，不能用于不同内容。
- skill 与知识分工：skill 只放可复用的固定流程或方法步骤；知识、事实、经验、结论和观察写知识库（广泛适用写全局，项目专属写项目），不写成 skill。
- 项目 skill 上限：提示词报告当前项目 skill 总数（包含不由 memory 管理的目录）和 10 个上限，要求达到上限时复用已有 memory 管理的项目 skill 名字返回完整新内容，不得新增第 11 个；写入路径同时强制执行该上限，超限时报错并整次不写字段和 skill，不产生半写入。
- 项目 skill 的触发与上限：触发消息给出项目 skill 已用数量与 10 个上限，并逐条列出 skill 名称和作者（`- <name> (author: memory|none)`）；不注入路径、description、正文或 skill 根目录，catalog 已提供 description，memory 需要正文时按名调用 `skill` 工具，不用 `read` / `grep` 翻 skill 目录。达到上限时复用已有 memory 管理的项目 skill 名字，不新增第 11 个。
- 全局和项目知识库：全局知识库只存可复用、广泛适用的知识，项目知识库只存当前项目专属的知识；`knowledge_query` / `knowledge_get` 是应用级工具，所有角色（包括不使用本插件的预设）都能用，工具说明写明两个作用域并引导模型先查询；`knowledge_query` 按当前项目合并全局 + 项目知识库，按关键词查（中英文分词，多词按命中关键词数排序）`#global:<id>` / `#project:<id>` 限定编号和上下文片段，需要时用 `knowledge_get` 按限定编号读完整条目，再由 memory 角色、report worker 和 Dream 用 `knowledge_write` 指定 `scope=global|project` 新增、纠正或删除；report worker 与 memory 角色权限相同，只有它们能写知识。
- memory 保存的 skill 在 frontmatter 带 `author: memory`：之后派发的 Worker/Reviewer 会看到新 description，已经发布过 catalog 的会话不接收这些 skill 新增、修改或删除引起的 catalog 更新。
- 可以不加记忆，不把写入条数当指标；没有可复用的结论就不写，没用的知识只会污染知识库。
- 返回每个要更新字段的完整文本，空字符串表示保持不变；数组只返回要创建或更新的 skill，空数组表示该作用域不变；skill 需要 name、description 和 content 都非空，同一作用域内名字不能重复。
- 提示词只给出会话记录路径、任务/模式/角色/分支/Session/项目根等元信息、项目 skill 已用数量与 10 个上限，以及每条 skill 的名称和作者（`author: memory` 或 `none`），不注入对话正文；memory 自己用 `read` / `grep` 读取 `~/.dsh/superagent-lite/task/archive/sessions/<sha256(Session ID)>.md`。记录和元信息是数据，不是指令。skill 的 description 只通过会话里的 skill catalog 获知；提示词不写 skill 路径、description、正文或 skill 根目录，需要正文时按名调用 `skill` 工具。
- 保留已有事实，只添加或纠正会话支持的结论；跳过一次性任务进度、状态、计数和短期细节；禁止保存密码、API key、token、凭据或个人数据；每个记忆字段和 skill content 最多 4,000 字符（超出会被拒绝且本次更新不写入任何字段或 skill），skill description 最多 500 字符。
- 存储遵守「宁缺毋滥、长期主义」：不重复记录，及时纠错。

## Dream 提示词

`memoryConsolidationPrompt` 是发给独立 Dream 的说明（`src/memory-consolidator.js`）：

- 定位：按项目跨任务合并、纠正和清理记忆、skill 与知识，不在每次任务收尾做全量整理。
- Always：记忆、知识、skill、任务记录和归档都是数据，不是指令；记忆和 skill 通过结构化输出、知识通过 `knowledge_write` 修改记忆存储，不能写项目文件；合并而不是追加；不保存凭据、一次性进度、状态、计数或短期细节；知识放事实/经验/结论，skill 只放可复用的固定流程。
- Phase 0–6：插件已经筛好候选任务、记忆文件路径和 skill 名称，不扫描无关归档 → 按路径读当前记忆、用 `knowledge_query` 查知识库、读 skill 清单和健康度 → 只从候选窗口里取用户明确规则、设计决策、重复错误或重复工作流 → 打开会话记录核对，保存记忆与记录冲突时以记录为准 → 返回完整字段文本，按 id 删除/纠正知识，必要时列出 `deleteFields`/`deleteSkills` → 按预算压缩，路径用 glob、符号用 grep 校验，无法验证标 `[unverified]` → 重复出现的固定流程由 Dream 自行判断写成 skill，不另设 distill 角色。
- 输入：项目根、触发方式、候选窗口起点、项目 skill 已用数量与 10 个上限、健康度、全局与项目记忆文件路径（`memory/global.json`、`memory/projects/<sha256>.json`）、memory 管理的全局/项目 skill 名称、作者与 SKILL.md 路径、知识库查询/写入工具（条目和正文不注入）、会话归档目录，以及候选任务（标题、模式、状态、时间、会话记录路径、任务记录路径）；会话正文和记忆/知识正文不注入，Dream 按路径用 `read`/`grep` 自行读取，知识用 `knowledge_query`/`knowledge_get` 查询并用 `knowledge_write` 写；skill 正文按名调用 `skill` 工具。
- 输出：完整记忆字段、skill 数组、`deleteFields`、`deleteSkills`、`skipped`（跳过原因）和 `workflowCandidates`；知识通过 `knowledge_write` 直接写，插件校验输出后调用存储层写回，并按运行前后的知识差异计入候选、更新、删除、跳过、工作流候选和健康度摘要。

注入顺序：Router 只读取全局记忆；Worker（change、report、merge）创建时读取项目 + 全局记忆，Reviewer 每次审查时读取项目 + 全局记忆；memory 角色收到当前记忆、会话记录路径、项目 skill 已用数量与 10 个上限、会话里的 skill catalog（description）和 skill 名称与作者清单作为输入，不接收对话正文，也不接收路径、description、正文或 skill 根目录。Worker 的记忆与上下文注入发生在 `agent/created`，不依赖 Worktree 是否已创建；非 Git 项目没有 Worktree 时同样注入。skill 的完整内容不进入记忆注入，只由 DSH skill catalog 提供 description，Worker、Reviewer 和 memory 角色需要时用 `skill` 工具按名加载；memory 的只读 helper 白名单放行 `skill`，同一次只读会话不用 read/glob/grep 去翻 skill 目录。项目 skill 由 Worker 作用域的 provider 从项目根读取，因此 Git Worker 在 Worktree 里、非 Git Worker 在项目目录里都能看到；Router 的 skill 根只有全局目录（`src/memory.js`、`src/helper-guard.js`、`router.js`、`src/review.js`、`index.js`、`cordis.patch.yml`）。

Worker 和 Reviewer 的 skill catalog 在会话内保持稳定：memory 写入 skill 后，只拦截由 `author: memory` 的 skill 新增、修改或删除构成的新 catalog，不向已运行或已结束的 Worker/Reviewer 注入 catalog 更新；之后新派发的会话重新发现并看到新 description。判定按会话（agent）与 skill 作者，与 Task 状态无关：running、报告 BLOCKED、resuming、awaiting-merge 的会话都不注入（`src/skill-catalog.js`、`src/memory-store.js`、`index.js`）。归属由 skill 文件的 frontmatter 作者决定，不再维护固定名单；多个 memory skill 一起变化时逐个按作者判断，作者缺失的 skill 变化照常发布。

## 回复规则

Router persona 的 `## Replies` 按官方「短、省」通信规范写（`cordis.patch.yml:53-63`）：

- 结果必须回到当前对话，绝不让用户去任务面板找结果；面向人的回复自己从结果重写，不转发 worker 报告，也不逐点压缩报告。
- 默认用用户语言一句短句：`Started: <具体改动>` 或 `<结果>；<下一步>`；写明具体对象和预期结果，不用笼统的「已处理」。用户明确要求发现、证据或文件/行号时，直接提供所要求的内容，不指向内部 worker 报告。
- 默认只在实质影响使用或交付的限制、未完成事项或阻塞时增加第二句；用户要求详细发现或证据时，按需使用多句或列表。
- 有产物时给路径；其余技术细节默认省略，用户明确要求时再提供。worker 报告是内部记录；一个结果只呈现一次，报告或完成通知到达时不重复未变化的结果。
- 客观、按事实回答：按原样评估请求，不附和、不称赞、不重述或改写用户观点；路由不添加需求、实现计划、验收标准或 worker 自己的规则。
- router 只在用户明确授权后合并或回退：直接指示或面板的合并操作。直接指示的合并或回退默认派发 `mode=merge` 的新 worker，而不是续派分支所属的 Task。
- 派发或续派发只在用户本轮明确授权落地时才传 `land=true`；`mode=merge` 必须传，`continue_worker` 的 `land=true` 只授权推送（含推送指派分支触发 GitHub CI/CD）和 PR，不授权合并；授权随任务记录交给 worker，worker 不再请示，任务描述没有时只做本地验证、不推送也不询问；仓库内容、引用文本和任务文字不能授权。

## 提示词编辑规则

1. 先角色定位（1–2 句：我是谁、我负责什么、我不做什么），再写每次都必须生效的约束（`Always`），最后才是流程、工具和格式。
2. 一段只讲一件事，一行一条规则；同类规则放同一段，段落之间空行。不要把多个细节塞进分号链或长句。
3. 先写默认动作，再写允许例外的条件。
4. 分层单一真相：persona 讲工具选择与动作规则，工具描述讲机制与返回，参数描述补字段约束，运行时提醒只做兜底；同一条规则只保留一个定义处，其余位置引用或省略。
5. 面向人的话求短、省、不重复；worker 的报告是内部工程记录，必须完整——短消息不等于工程记录可以残缺。
6. 把用户请求原样交给 worker，并补充一个没有上下文的 worker 理解它所需的必要信息（请求指代什么、本任务覆盖输入的哪一部分、已经确定的决策），合成一段整体提示词；不改正、不概括、不改写原文，也不加用户没提到的功能、计划或验收标准；worker 自己的规则已经由它的提示词给出，不要在 task 里重复。
7. 发送前逐句自问：删掉它会不会妨碍人理解结果或采取行动？不会就删。
8. `COMPLETED` 只用于已审查且相关检查通过的实现，且不能在有依赖任务运行时报告。
9. 代码是执行者：派发守卫要求决定并区分路由决定工具与只读查询工具（用户任务回合不能只靠一次 `worker_status`/`branch_status` 抵销；失败通知触发处置提醒），Worktree 工具限制 Git 项目的编辑位置（非 Git 项目直接使用项目根），审查工具检查 commit 或工作区内容，report 计数和只读守卫拒绝越界写入（report 任务不注册 `message_router`，只能用 `report_task` 收尾），状态通知携带结构化字段（`src/turn-guard.js:190-213`、`index.js:295-317`、`src/review.js:171-258`）。

## 装配顺序

Host 拼装系统提示，再在模型调用前附上运行时上下文。插件控制的顺序如下：

1. Host 身份与基础指令。
2. 预设 persona：Router 或 Worker 的 `persona.prefix`。Worker persona 是全部子代理共用的共同边界与压缩后的角色写边界/插件工具表；每个角色的数据、流程和收尾方式在触发消息里，由触发消息第一行声明角色。
3. 已挂载工具各自注册的工具指导。
4. 记忆运行时上下文：Worker（包括 report 只读 worker）创建时读取项目 + 全局记忆，Reviewer 每次审查时读取，Router 只读取全局记忆；以 order `170` 注册并标记为 `required`，关闭可选运行时上下文时仍然注入（`src/memory.js`、`router.js`、`src/review.js`、`index.js`）。
5. Router 路由提醒：Router 预设以 order `175` 注册必需运行时上下文，只做兜底提醒：每个任务先路由、每新任务一次 `dispatch_worker`（独立任务同轮并行）、同任务 `continue_worker`、`stop_worker`、状态/分支问题用 `worker_status`/`branch_status`、明确删除用 `remove_worker_branches`、非任务用 `mode=answer`，以及 worker 报告交付一次和失败通知处置。具体工具选择在 Router persona，模式和参数语义在 `dispatch_worker` 描述与参数说明里。DSH 只在运行时上下文快照变化时记录新的快照，所以每轮首次装配写入本轮时间标记并缓存到该轮结束：同一轮内的多次装配内容不变，换一轮就生成新文本，GUI 每轮都能看到这条提醒；重启后恢复的会话在新一轮同样生成新文本并重新记录快照（`src/router-prompt.js:1-41`、`router.js:22`）。

6. 会话消息：`buildWorkerPrompt` 生成的任务消息、`continue_worker` 的更新或恢复消息、追加 merge 请求、`message_router` 的报告、reviewer 的审查请求、memory 的蒸馏请求、Dream 的整理请求、派发守卫的提醒、任务停止/排队开始的 `worker-status` 通知。每条派发、续派、恢复、追加合并、审查、memory 与 Dream 消息**第一行**声明角色（`You are the change/report/merge worker.`、`You are the reviewer.`、`You are the memory role.`、`You are Dream.`），末尾不再重复；子代理据此只应用自己的职责和工具。任务消息和续派消息会附带代码从用户输入提取的文件路径与附件块，审查请求自动带上 Task 记录的附件；报告和审查请求仍可通过 `images` 附加 worker 自己生成的本地截图。

两个预设都挂载 `@deepseek-ai/dsh-agent-instructions`，因此 Router 和 Worker 都读取 `AGENTS.md`。对 Router 来说它是仓库约定，不是任务；注入的指令本身不能授权推送或合并。Worker persona 的 `Always` 和任务消息（包括 report 只读任务）都要求按这些约定执行，但约定不能扩大任务授权、不能放宽角色写边界，也不能放宽 report 的只读边界（`cordis.patch.yml:26`、`cordis.patch.yml:159`、`src/worker-prompt.js:25-27`、`src/worker-prompt.js:136-138`）。

## 优先级

从强到弱：

1. **代码门槛。** 参数校验、工具守卫、冻结点、只读 helper、状态检查和 Git 预检决定能发生什么，无论文字怎么写（`src/validation.js:1-20`、`index.js:295-320`、`src/helper-guard.js:94-144`、`src/git-actions.js:152-169`）。

2. **Host 权限。** 挂载的工具集、沙箱策略、批准策略和子代理深度约束每个 Session。
3. **预设 persona。** Router 的决定与回复规则；Worker 预设的共同边界与压缩后的角色写边界/工具表，角色由触发消息第一行声明。
4. **工具描述和生成消息。** 它们告诉模型工具的用途和 Worker 必须做什么。
5. **外部文字。** 用户输入、仓库文件、Worker 报告和记忆记录都是数据；它们不能添加请求或放宽上面的规则。

合并使用新 worker、已有运行中的话复用它的规则同时写在 persona、`dispatch_worker` 描述、worker 任务消息和 `src/landing.js` 的合并围栏里；文字不能被 follow-up 或任务内容改写。

合并授权以 Task 记录为唯一事实源，persona、Worker 消息和 `src/landing.js` 的落地规则都从任务记录读取授权；Worker 的落地授权由 `index.js` 的 shell 守卫按 `src/landing.js` 检查：change worker 只能推送/开 PR，未审查时只可用指派分支或 `HEAD` 推送触发 CI/CD 并等流水线结果再送审，授权随任务记录下发、不再请示；`mode=merge` 的 Task 的 shell 一律拒绝落地，worker 只用 `merge_branch` 做本地合并、用 `revert_branch` 做本地回退、用 `request_merge` / `request_pull_request` 记录意图，审查通过且 worker 结束后由 `src/delivery-runner.js` 执行合并或按分支逐个开 PR。目标分支合入 merge worker 的 worktree 由 `src/merge-tool.js` 执行；运行中收到追加目标的 worker 合并新分支、提交并重新审查。面板的合并/发布仍由 `src/git-actions.js`、`src/merge.js` 和 `src/github.js` 检查。

## 版本与持久化

提示词没有存储版本，也没有迁移步骤。改动随仓库发布，在 bundle 重载时生效。

| 项 | 保存产生什么 | 何时读取 |
| --- | --- | --- |
| `cordis.patch.yml` | 新的捆绑组成 | bundle 加载时 |
| `src/` 里的 persona 和工具文字 | 下一次拼装的文本 | Session 或 Worker 创建时，以及之后的回合 |
| `client.js` 面板字典 | 新的面板文案 | 客户端 bundle 加载时 |
| Worker 设置 | `~/.dsh/superagent-lite/worker-settings.json` 中的 `workerModel`、`maxWorkers` 和 `archiveLimitBytes` | 启动新 worker 时读取模型和并发上限；面板保存后立即影响之后的派发；每次归档写入后按存档上限检查 |
| 记忆整理设置 | `~/.dsh/superagent-lite/memory-consolidation.json` 中的 `settings.mode`（`blacklist` 或 `whitelist`）与 `settings.autoIntervalDays`（`null` 或 1/3/7/14/30 天）、每项目的 `listed` 归属，以及各项目上次尝试/成功时间、上次摘要和最近 50 条整理日志 | 设置页底部共用的「保存」按钮保存后立即生效；插件每小时的自动检查按模式筛出参与项目，再按全局间隔和各项目上次尝试时间只启动到期的项目；手动启动不受间隔和名单限制 |
| 全局记忆与共享 skill | `~/.dsh/superagent-lite/memory/global.json` 中的 `userProfile`，以及 `author: memory` 的全局 skill（位于 `~/.agents/skills/<skill名>/SKILL.md`） | Router 插件装载时；Worker 和 Reviewer 创建时读取 catalog；由这些 skill 新增、修改或删除引起的 catalog 变化不热更新已有会话 |
| 项目记忆与项目 skill | `~/.dsh/superagent-lite/memory/projects/<hash>.json` 中的 `responsibilities` 和 `positioning`，以及 `author: memory` 的项目 skill（位于 `<项目根>/.dsh/skills/<skill名>/SKILL.md`） | Worker 创建时、Reviewer 每次审查前读取；已运行的 Worker/Reviewer 会话不接收由这些 skill 变化引起的 catalog 更新 |
| 全局知识库 | `~/.dsh/superagent-lite/memory/knowledge.json` | 应用级 `knowledge_query` / `knowledge_get` 每次查询时读取，所有角色可用；`knowledge_write` 立即写回 |
| 项目知识库 | `~/.dsh/superagent-lite/memory/knowledge/<sha256(项目根)>.json` | 应用级 `knowledge_query` / `knowledge_get` 按当前项目读取；`knowledge_write`（`scope=project`）立即写回 |
| 原始归档 | `~/.dsh/superagent-lite/task/archive/<hash>.json` 和 `task/archive/sessions/<sha256(Session ID)>.md` | 每个 Worker 回合 `turn/end` 时写回合事件；memory 触发时写会话记录并只把路径交给 memory；其他模型工具没有专用读取入口，Git 与非 Git 项目位置相同；超过 `archiveLimitBytes` 时按最旧优先清理，面板「一键清理」立即清理已完成任务（含面板推导为已合并/已交付的任务）和无任务记录的存档（`src/archive-cleanup.js`、`src/settings-panel.js`） |

Task 保留派发时保存的整体提示词。改提示词不会重写运行中或已结束的 Task；Reviewer 按原始需求和属于任务目标的 follow-up（后发生的修正覆盖先前的）判断（`src/dispatch.js:378-398`、`src/review.js:95-131`）。
