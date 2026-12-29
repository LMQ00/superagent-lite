# Superagent 轻量版

一个 DeepSeek Harness 插件：把项目工作从对话里分派出去，交给在 Git 项目里使用独立 Worktree、在非 Git 目录里直接执行、并都接受只读审查的 worker。只有直接用户输入是 request：router 把明确要求做某件事的输入和需要核实的问题都当作任务；顾虑、评论、信息性说明，和能从对话或已有知识直接回答、无需核实的提问不派 worker，必要时只回答或追问；worker 报告把结果交付给用户一次，worker 失败/意外停止通知先用 `worker_status` 确认、能恢复且无需新用户决定或授权时用 `continue_worker` 恢复同一任务，否则明确告诉用户发生了什么，不能只回「已知悉」；环境/时间/摘要可忽略，用户停止的 cancelled 不重开，重复通知只处理/报告一次。输入里有几个独立任务就做几次调度决定，同一轮可以并行派发多个 worker，router 不替 worker 干活。

- router 收到输入后调用 `dispatch_worker` 并写明 `mode`：`change` 只在需要改项目文件时使用，`report` 承担其余所有不碰代码的 worker 任务（需要核实的问题，或明确要求查证、编译、构建、只靠命令执行就能完成或获知的任务，或直接增删改知识库的任务，可写 `./tmp` 临时文件和 `./out` 产物并可按 memory 同权限维护知识库，作为一个新任务时单独派一个 worker），`answer` 只在输入不是任务（顾虑、评论、信息性说明，或能从对话或已有知识直接回答、无需核实的提问）时直接回答或只追问一个澄清问题，不派 worker、不建任务，`merge` 是单例 git 操作模式：合并已交付分支、回退（撤销）已合入 base 的分支，或为它们逐个开 PR（没有正在运行的 merge worker 时派发新的，有则把合并或回退请求追加给同一个 worker；用户没有点名分支时默认处理项目里所有未合并的 worker 分支，回退必须点名已合入的分支）；删除 worker 分支及其 worktree 用独立的 `remove_worker_branches` 工具（不派 worker、不建任务，运行中的任务、base branch、非本插件创建的分支和有未提交改动的工作树会被拒绝，`./tmp` 和 `./out` 下未跟踪临时文件除外）；对已派发的 worker，`continue_worker` 追加要求，`stop_worker` 直接终止它当前的执行（任务记录保留为已取消，面板按失败显示），两者是 Router 的 worker 管理工具。每轮注入的路由提醒只做兜底：路由每个任务、每新任务一次 `dispatch_worker`（独立任务同轮并行）、同任务 `continue_worker`、`stop_worker`、任务或分支状态用 `worker_status`/`branch_status`、明确删除用 `remove_worker_branches`、非任务且非状态问题用 `mode=answer`，并提示报告交付与失败通知处置；工具选择写在 Router 初始提示词，机制和返回写在工具描述，字段约束写在参数描述。Router 初始提示词按 `Always`、`## Handling`、`## Tools`、`## Authorization`、`## Replies`、`## Examples` 分层，显式列出允许直接调用的插件工具，按输入类型给动作，保留「可自行解决的 worker 错误/阻塞通过路由解决」的规则，禁止只回「已知悉」。输入里有多个独立任务时，为每个任务各调用一次 `dispatch_worker`，同一轮的多个调用并行执行并各自启动 worker。交给 worker 的整体提示词（派发和续派都一样）先原样复制用户的原始请求，再补充一个没有上下文的 worker 理解它所需的必要信息（请求指代什么、本任务覆盖输入的哪一部分、已经确定的决策），不改正、不概括、不改写原文，也不增加用户未提到的功能、计划或验收标准。 change、report 和 merge 都要求 `project` 参数填写目标项目的绝对路径，它与面板项目筛选使用的项目根一致；`answer` 不派 worker，也不接受 `project`。Git 项目 checkout 在派发前有未提交改动时（`./tmp` 或 `./out` 下的未跟踪临时文件本身不触发 stash，但一旦 stash 会随其他改动一起被收起并列入清单），插件先用 `git stash push --include-untracked` 自动 stash，忽略文件和 `.agents/worktrees/` 下的插件工作树保持不动，并把 stash 的文件清单作为 `stashedFiles` 放进 `dispatch_worker` 的工具结果，Router 据此告知用户改动已 stash、可用 `git stash pop` 恢复；同一项目的并行派发按项目根串行检查与 stash，只有第一次真正 stash。worker 因此属于该项目，记忆、skill 和知识库都按该项目解析，Router 可以给当前目录之外的项目派工。
- worker 在独立分支和 Worktree 中修改文件，提交后调用 `review_worker_commit`，由一个独立子代理审查该提交；reviewer 只能写 `./tmp` 下的临时文件，不能写改其他路径，也不能运行创建或改变分支、引用、历史或索引的 git 命令；只读的 git 指令按子命令和参数放行（如 `git branch --list`、`git branch -a`、`git tag -l`、`git stash list`、`git worktree list`、`git remote -v`），`git branch <name>` 这类创建或删除分支的写法仍被拒。新任务的目录和分支用可读的英文短名加 Task ID 后缀命名，如 `sl-fix-plan-color-0123456789ab`。所有子代理共用同一份 worker 初始提示词，只保留共同边界和压缩后的六角色写边界/插件工具表；每个角色的数据、流程和收尾方式在各自触发消息里。每条触发消息（派发、续派、恢复、追加合并、审查、memory 和 Dream）**第一行**声明当前角色（如 `You are the report worker.`、`You are the reviewer.`、`You are Dream.`），末尾不再重复；上下文压缩后新触发消息仍能确定角色。知识库查询写成全局工具——所有角色都能用 `knowledge_query` / `knowledge_get`，包括不使用本插件的标准 DSH 对话（DSH `0.3.0-rc.3` 及之后的内置 chat 预设把工具限制为 `web_search`/`web_fetch`，chat 会话除外），只有 memory、Dream 和 report worker 能用 `knowledge_write` 写入。落地授权以 Task 记录为唯一事实源：Router 只在用户输入明确授权时设置 `land=true`（含推送指派分支触发 CI/CD），change worker 只按任务记录授权推送自己的指派分支，不从 requirements 文本推断授权，不再询问；report 任务拒绝 `land=true`。
- 不属于任何 Git 仓库的文件夹同样可以走完 change 和 report 流程：worker 直接在该目录执行，不建分支、Worktree 或提交；`review_worker_commit` 改为审查当前项目文件和实际工作区内容，任务以审查通过为完成。Git 专有的合并、发送 PR 和删除分支在非 Git 目录不可用。同一个会话里目录后来执行 `git init` 并提交后，继续/恢复该任务或启动排队中的任务时会重新读取 Git 事实，自动切换到分支和 Worktree 流程。
- 审查通过的分支默认停在 reviewed commit；change worker 携带 `land=true` 时只可推送指派分支或开 PR。验证（本地编译/测试或 CI/CD）要在提交 review 之前完成：用户明确允许推送到 GitHub CI/CD 时，授权随任务记录一起交给 worker，change worker 可直接把当前分支推送到远端触发流水线，等到结果后再送审，不需要再向 Router 或用户请示；任务描述里没有这项授权时就只做本地验证，不推送、也不询问。PR 和合并仍要求 reviewed commit。用户明确授权合并、回退或为已交付分支开 PR 时，router 派发 merge worker：如果已有 merge worker 在运行，新请求追加给正在处理的那个 worker，不再派第二个。merge worker 对合并请求用 `merge_branch` 把目标分支合入自己的 worktree 分支并处理冲突，对回退请求用 `revert_branch` 在自己的 worktree 分支上撤销该分支 merge commit 的改动并处理冲突，审查合并或回退结果后用 `request_merge` 记录合入 base branch 的意图；PR 请求（`operation=pull-request`）使用独立 PR 提示词模板，用 `request_pull_request` 记录目标仓库，不创建 Worktree、不提交或审查，不合并这些分支，也不用于回退；回退请求（`operation=revert`）使用独立回退模板。审查通过且 worker 结束后由插件执行实际操作：合并把 reviewed merge branch 本地合入 base branch，PR 则按分支逐个推送 reviewed SHA 并用 `gh` 打开，一个分支一个 PR。你也可以在面板合并或发送 PR：合并始终是本地 `git merge --no-ff`，不需要 `gh`；发送 PR 时选择一个 GitHub remote，推送审查过的 SHA。
- 只有需要改项目文件时才走 `mode=change`；需要核实的问题，或明确要求查证、诊断、编译、构建、只靠命令执行就能完成或获知的任务走 `mode=report`：不建分支、不提交、不审查，worker 可在项目 checkout 里只读检查，只允许在 `./tmp` 下写临时文件、在 `./out` 下放生成的产物（report worker 启动时若 `./tmp` 或 `./out` 不存在会自动创建），也可用网页搜索、网页读取和知识库查询做资料调研；知识库写入与 memory 角色权限相同，可新增、纠正、删除条目，有明显可复用结论时在交付前写进知识库、没有也可以不写，最后用 `report_task` 把结论和证据交回 router（产物路径放进报告；report 任务不注册 `message_router`）；worker 仍按仓库 `AGENTS.md` 的约定执行，但该约定不能扩大只读任务的授权。
- 想知道某个任务是排队中、运行中、已交付、已取消还是失败，直接问 router；它用 `worker_status` 查询本会话派发的任务（包括派到其他项目的任务），按项目分组，不重新派工。想知道项目里有哪些 worker 分支和 worktree，用 `branch_status`：按项目列出每个 Git 项目现有的 worker 分支和 worktree（分支名、对应任务 ID、tip、worktree 路径、是否已合入 base、worktree 是否干净）。任务被停止、排队中的 worker 开始执行、worker 回合失败时，router 会收到 `superagent-lite-worker-status` 通知：开始/取消通知是背景且无需动作（用户停止的 cancelled 不重开）；失败通知带结构化字段（`status=failed`、`requiresAction`、`taskId`、`failure`，含 worker 回合错误消息和错误码、没有 Worktree 等插件检查结果），要求先用 `worker_status` 确认，能恢复且无需新用户决定/授权时用 `continue_worker` 同一任务，否则明确告知用户，不能只回「已知悉」；`worker_status` 和面板也能看到同一段原因。

## 安装

前置：DSH `>=0.2.2-rc.1 <=0.2.3-alpha.1 || >=0.3.0-rc.1 <=0.4.0-rc.1`、Node.js 24.9 或更新、Git。发布到 GitHub 还需要已登录 `github.com` 的 `gh`。

包发布在 npm registry，直接从 registry 安装，不需要 clone 仓库：

```bash
npm i @lmq00/superagent-lite
```

1. 打开 DSH Web 的插件管理器，点「添加插件」。
2. 输入 `@lmq00/superagent-lite`，从 npm registry 安装并启用这个 bundle。
3. 新建会话，在预设里选「Superagent 轻量版」。

安装成功后，新会话的预设列表出现「Superagent 轻量版」。

## 使用

在「Superagent 轻量版」会话里直接说清要改什么。router 用一句话回复是否已派工和下一步：结果回到当前对话，不让人去任务面板找；不转发 worker 报告，只从结果重写，有产物时（worker 有产物时也会把路径一并放进发给 router 的报告）把产物路径告诉用户，其余文件路径、提交哈希、测试数量和实现细节留在 worker 报告里，同一结果只说一次。worker 的报告是内部工程记录，即使面向用户的回复只有一句也保持完整证据。

- 明确要求做某件事的输入，以及需要核实才能回答的问题，都会成为任务，即使写成问句也一样；只是在表达顾虑、评论、说明信息，或提问能从当前对话和已有知识直接回答、无需核实时，router 不派 worker，直接回答、必要时只追问一个澄清问题，问任务或分支状态时用状态工具。
- 同一个未发布任务需要补充或修改时，继续在 router 会话里说；`continue_worker` 先原样复制你的要求，再补上 worker 需要的上下文，送给同一个 worker。任务 BLOCKED 后会恢复同一个 worker（即使它还没创建 worktree）；任务还在排队时，`continue_worker` 也会把要求记录下来，Worker 启动时按顺序在 dispatch 消息之后送达。每次投递前都会核对任务记录里的 worker 分支：分支已合入 base、已被删除（包括手工 `git branch -D`、插件没写 `branchDeletedAt`，以及记录里 worktree 路径还在的情况）时直接报错，不投递消息也不改任务记录；worker 仍在运行或任务还没有 approved review 也照样核对。恢复已结束的任务时，登记的 Worktree 已不存在同样拒绝。report 任务用 `report_task` 交付结论后会冻结；再追加指令时 `continue_worker` 会解冻同一个 worker，follow-up 开始的新 step 把已交付（`completed`）的任务重新打开，Worker 完成补充后再次调用 `report_task` 交付更新后的报告。
- 要让 router 停止某个任务正在执行的 worker，直接说停掉它；`stop_worker` 直接终止当前执行，任务记录保留为已取消，面板按失败显示，worker 分支和 worktree 不删除。
- 需要核实的问题（查仓库、运行命令、核实事实），或需要查证、诊断、分析、查找、编译或构建时，router 用 report 模式派工（不改项目文件，只可写 `./tmp` 临时文件、在 `./out` 放产物和维护知识库），worker 可以联网检索和读取网页做调研，任务结束后不留分支和提交。只有能从当前对话和已有知识直接回答、无需核实的提问，或表达顾虑时，router 才不派 worker。
- 用户输入里的文件和图片由代码自动转交：用户直接发送的本地文件路径，以及粘贴进 DSH 输入框的图片或上传的文件，插件从 Router 当前回合的用户消息里提取，解析成本地绝对路径和 Host 附件块后发给 worker，并记入 Task 的 `images`、`files`、`attachmentPaths`；审查请求自动带上这些附件，不需要 Router 手动传。Router 工具不再有 `images` 参数；worker 仍可在 `message_router`、`report_task`、`review_worker_commit` 的 `images` 里传本地截图。图片块要求接收方模型声明支持图片输入，路径文本没有这个限制。
- 在非 Git 目录里也可以直接说清要改什么：派发、执行、审查和记忆走与 Git 项目相同的状态机，只是不建分支、Worktree 和提交；审查通过后任务直接完成。合并、发送 PR 和 `land` 授权需要 Git 仓库。目录后来变成 Git 仓库（`git init` 并提交）后，已有任务在下次继续/恢复或排队启动时自动改用 Worktree 流程。
- 换一个业务目标就是新任务，router 会派新的 worker，即使和正在跑的任务改同一批文件；同一轮里有多个新任务时，各任务各一次 `dispatch_worker` 调用并行派发。合并、回退和发 PR 请求也是新任务：即使点名了已有任务，router 也走 `dispatch_worker` 的 `mode=merge`，不续派该任务原来的 worker；已经有 merge worker 在跑时，新请求追加给它，不另起一个。用户只说合并或发 PR 而没有点名分支时不要传 `branches`，插件会处理项目里所有未合并的 worker 分支；回退用 `operation=revert` 点名已合入 base 的分支或任务 ID；开 PR 用 `operation=pull-request`，使用独立 PR 模板。发 PR 时一个分支一个 PR，不合并成一个分支。要清理已合并或放弃的 worker 分支时，直接让 router 调 `remove_worker_branches`，用分支名或任务 ID 指定目标；删除前的安全边界和面板「删除分支」一致。
- 合并与发送 PR 需要动作执行时 Session 具有完整文件访问权限；本地合并还需要 router 会话仍在运行。

## 记忆

记忆分全局和项目两层，项目记忆按项目根隔离，不跨项目混用；知识库也分全局和项目两层，全局知识所有项目共用，项目知识只在所属项目可见。Router 只注入全局记忆；Worker（包括 report、merge 这类只读或受控 worker）和 Reviewer 同时注入所属项目的项目记忆和全局记忆。

- 全局记忆保存用户画像和多个所有项目共用的 skill；项目记忆保存职责、定位和最多 10 个适用于当前项目与职责的 skill。职责和定位是小段固定注入的内容；每个 skill 只把 description 放进 skill catalog，完整内容按需用 `skill` 工具加载。memory 角色触发时同样只依赖这个 catalog：需要某个 skill 时按名调用 `skill` 工具；触发消息只列 skill 名称和作者（`author: memory` 或 `none`），不写路径、description 或正文，也不用 read/glob/grep 翻 skill 目录。
- 记忆内容按用途分工：知识、事实、经验、结论和观察写进知识库，广泛适用的写全局知识库，只属于当前项目的写项目知识库；skill 只放可复用的固定流程或方法步骤。项目 skill 同时最多 10 个，达到上限后 memory 不能再新建：写入路径会拒绝并返回明确错误，提示词要求复用已有 memory 管理的项目 skill 名字返回完整新内容，或把内容写进知识库；超出上限的那次提取不会写入任何记忆字段或 skill。
- 每个 skill 用自己的名字和目录：全局 skill 写在 `~/.agents/skills/<skill名>/SKILL.md`，项目 skill 写在 `<项目根>/.dsh/skills/<skill名>/SKILL.md`。memory 写入的 skill 在 frontmatter 里带 `author: memory`；同名冲突不会覆盖不由 memory 管理的 skill。项目 skill 由 Worker 作用域的 provider 从项目 checkout 读取，Worker、Reviewer 和 memory 角色能在 catalog 里看到它们的 description；Router 不扫描项目 skill。项目 skill 目录会写进 `.git/info/exclude`，避免弄脏需要保持干净的项目 checkout。不同项目的记忆是分开的。
- 既有的 `superagent-project-memory` 和 `superagent-shared-memory` 继续可用：它们按旧名字读取，下一次 memory 写入时会补上 `author: memory`。其他按内容命名的新 skill 各自独立并存。
- 记忆写入的 skill 只对之后新派发的 Worker 和 Reviewer 生效。已运行或已结束的 Worker/Reviewer 会话保留自己启动时的 skill catalog，不会因为 memory 写入而收到 catalog 变更提醒并继续行动。归属按 skill 文件里的作者判断：新增、修改或删除的 skill 全部带 `author: memory` 时，这次 catalog 变化不注入已有会话；判定只看会话（agent）和 skill 作者，与任务状态无关，running、报告 BLOCKED、resuming、awaiting-merge 的会话都不注入。作者缺失的 skill 按普通 skill 处理，变化照常发布。
- 知识库分全局和项目两层，内容都不注入角色上下文。全局知识库存可复用、广泛适用的知识，保存在 `~/.dsh/superagent-lite/memory/knowledge.json`；项目知识库按项目根隔离，保存在 `~/.dsh/superagent-lite/memory/knowledge/<sha256(项目根)>.json`。`knowledge_query` 和 `knowledge_get` 是应用级工具，所有角色（Router、Worker、Reviewer、memory，以及不使用本插件的预设；DSH `0.3.0-rc.3`、`0.3.0-rc.4` 的内置 chat 预设只放行 `web_search`/`web_fetch`，chat 会话除外）都能用：`knowledge_query` 按角色当前所属项目解析项目知识库，再与全局知识库合并查询；英文按单词、中文按相邻两字切分，多词查询按命中的关键词数量排序，单个关键词仍按子串匹配以兼容旧查询，结果带 `#global:<id>` / `#project:<id>` 限定编号和匹配关键词前后的上下文片段；`knowledge_get` 按限定编号读取完整条目。工具说明写明两个作用域并引导模型先查询。memory 角色、report worker 和 Dream 能用 `knowledge_write`；report worker 与 memory 权限相同，可新增、纠正或删除，新增、纠正或删除时必须指定 `scope=global|project`，项目作用域按当前项目解析；安装 owner 也可以在面板里删除单条知识，删除后查询不再返回该条目。
- 每个 change 任务收尾时，`message_router` 发送最终报告后会触发一次 memory 角色。memory 不再收到整段对话：触发消息只给会话记录的可读路径和任务、角色、分支等元信息，项目 skill 已用数量与 10 个上限，以及每条 skill 的名称和作者（`author: memory` 或 `none`）；不写路径、description 或正文，不给 skill 根目录。skill 的 description 仍由会话里的 catalog 提供，memory 需要完整内容时按名调用 `skill` 工具（`src/memory.js:220-269`、`src/helper-guard.js:7-22`）。项目 skill 达到 10 个时，提示词要求复用已有 memory 管理的项目 skill 名字，不新增第 11 个。memory 自己用 `read` / `grep` 按需读取会话记录后返回需要更新的记忆字段；插件只写回发生变化的字段和 skill。没有可复用的结论就不写，也不把写入条数当指标；记忆写入遵守「宁缺毋滥、长期主义」：不重复记录，及时纠正，不保存一次性进度、状态、计数、密码、密钥、token、凭据或个人数据。没用的知识只会污染知识库，宁可不写。
- memory 读取的会话记录写在 `~/.dsh/superagent-lite/task/archive/sessions/<sha256(Session ID)>.md`，在触发时由 Host 写入完整会话和最终报告工具名；Worker 每一轮的原始事件仍按回合归档在 `~/.dsh/superagent-lite/task/archive/`，保留 Session 序号和轮内编号。归档只由 Host 写入，只有 memory 角色拿到记录路径并读取，其他模型工具没有专用读取入口。
- Dream（内部标识仍是 `memory-consolidator`）是独立于任务收尾 memory 角色的只读 helper：它按项目跨任务压实已有记忆、skill 和知识库，而不是在每次任务结束时做全量去重。触发默认只手动（面板「设置」底部的「手动整理项目」，可多选或只选一个项目立即整理）；面板顶部三个控件设置全部项目共用的自动整理间隔（仅手动，或每 1、3、7、14 或 30 天）、黑名单/白名单模式和名单内容；黑名单下没被勾选排除的项目参与，白名单下只有被勾选的项目参与；每个项目独立记录上次尝试时间，默认关闭。面板中间是可滚动的整理日志终端。Dream 是 Router 的 helper 子代理，不创建 Task，不占面板「设置」的并发 worker 名额，只和 worker 一起计入 DSH Host 的 `maxActiveSubagents`。自动检查由插件自己的计时器执行，不挂在某个会话回合上，也不会让一个项目的整理压住其他项目。插件先按时间窗口和任务状态筛出候选任务与会话记录路径，再把记忆文件路径、skill 名称/作者与 SKILL.md 路径、知识库查询方式和预算交给 Dream；记忆与知识库正文不注入，Dream 用 `read` 和 `knowledge_query`/`knowledge_get` 自行查。Dream 按固定六阶段执行：定位数据 → 定向读现有记忆 → 收集候选 → 回原始会话记录验证 → 合并/纠正/删除而非追加 → 压缩校验。Dream 的记忆和 skill 通过结构化输出修改，知识库用 `knowledge_write` 直接写，不能写项目文件；`write`/`edit` 等写工具被只读守卫拒绝。它以 `superagent-lite-worker` 预设启动，以便使用 `read` / `glob` / `grep` / `skill` 和只读 shell；写改工具仍被只读守卫拒绝。它只写更新过的字段、skill 和知识，删除过期知识或整个过时字段/skill 需要显式列出。重复出现的固定流程由 Dream 自己判断并写成 skill，不另设 distill 角色。每次整理由插件计算固定摘要（候选、更新、删除、跳过、工作流候选和健康度），整理日志行显示候选、更新、删除和跳过。全局自动整理间隔、黑/白名单模式与名单归属、各项目上次运行时间和最近整理日志都保存在 `~/.dsh/superagent-lite/memory-consolidation.json`；面板中间的整理日志终端按时间倒序列出每次开始、完成或失败、触发方式、项目和摘要（`src/memory-consolidator.js`、`src/memory-consolidator-panel.js`、`src/helper-guard.js`）。

## 面板

侧栏打开「项目任务」。面板分「项目任务」「设置」「记忆系统」「分支 / worktree」四个标签页，任务列表在固定面板的滚动区里滚动，页面本身不会被撑长。任务列表是唯一的状态分类来源：顶部有刷新按钮，有任务时出现「全部」加未合并、运行中、未审查、已完成、失败、仅回答六个状态筛选，以及单独筛出排队任务的「排队中」筛选和项目筛选，下面按这六类分组；「排队中」不是第七个状态，只筛出等待并发名额的任务，它们仍归在「运行中」组并计入运行中计数。

- 状态由任务记录加事实推导：Git 项目的 change 任务在 review 通过、worker 用 `message_router` 向 Router 报告时就落为 `awaiting-merge`，面板立刻显示「未合并」；同一回合随后还要跑 memory 收尾，它不再改变这个显示，也不会把行拉回「运行中」。当前提交已审查未合并是「未合并」；提交没有通过审查是「未审查」；已合入基础分支、非 Git 任务审查通过、worker 完成但没有提交是「已完成」，worker 工作树已不在时用记录的 reviewed HEAD 核对是否已进基础分支；report 任务一旦通过 `report_task` 交付结论就按「仅回答」收尾，不再进入审查或合并判断；审查记录属于同一项目的另一个任务、但提交相同，也只在显示层当作已审查，不写回本任务，直到合并或发送 PR 动作把可交付状态落盘。非 Git 任务没有分支、Worktree 和 Git 动作，审查通过且 Worker 结束后完成。
- 任务行显示状态、标题、项目、更新时间、任务 ID、router/worker 会话按钮和失败原因；失败原因只在当前失败的任务上显示，失败后经 `continue_worker` 继续执行到运行中、未审查、未合并、已完成或仅回答时隐藏，成功继续完成时清除旧原因；有 PR 时给出链接。「未确认」标签表示记录仍在进行中，但对应的 worker 会话已经不在了；「排队中」表示 worker 正在等待并发名额；「已取消」表示任务被用户停止，是 `cancelled` 终态，不是失败或交付阻塞。失联的 `starting`、`running` 或 `resuming` 记录超过 2 分钟没有活着的 worker 会话时，插件启动扫描和每次队列 pump 都会回收：先核对 Review 结论、worker 分支和 Worktree HEAD，Review 已通过且 HEAD 仍等于 reviewed HEAD 时落为「未合并」（`awaiting-merge`），否则落为失败并写明是缺 turn/end 还是会话在恢复前结束；Task 记录保存最后写入它的插件进程 PID（`ownerPid`），只要该 DSH 进程仍在运行，另一个加载插件的进程（另一 Host/profile、隔离 probe、CLI 或测试）就不会回收或启动这条记录，DSH 未重启期间其他对话不会被误改；不需要手动改任务文件。
- 未合并行有「合并」和「提交 PR」。合并弹窗列出项目工作区的本地分支供你选择，确认后只做本地 `git merge --no-ff`，不需要 `gh` 账号。
- 凡是还有 worker 分支的任务行都有「删除分支」，已合并、已交付 PR 和未合并的分支都可以删除。确认弹窗显示分支名；未合并分支会提示删除会丢弃分支及其工作树且无法恢复。Host 先移除该任务登记且干净的工作树，再删除分支；任务仍在运行、工作树有未提交改动（`./tmp` 和 `./out` 下未跟踪临时文件除外，移除前会清掉）、工作树移除失败或移除后仍存在、分支被其他工作树检出时拒绝并返回明确错误。删除成功后该行按 Host 返回的最新视图就地更新，不重新加载列表。
- 运行中、排队中、以及已经报告但 worker 还在跑 memory 收尾的任务有「停止」：面板发送 `POST /superagent-lite/tasks`（`action=stop`），Host 先把任务写成 `cancelled` 终态，中断 worker 会话，并立即释放它占用的并发名额，让排队任务按顺序启动；在 router 里要求停止时由 `stop_worker` 走同一路径；重复停止是幂等的。停止不删除记录，也不删除 worker 分支或工作树；已取消的任务仍显示在「失败」分组，并带「已取消」标签，以便和 worker 失败（`failed`）、交付阻塞（`delivery-blocked`/`merge-conflict`）区分。
- 每行有「删除任务」：运行中、排队中或报告后 worker 仍在收尾的任务会先执行停止、确认 worker 已停，再移除任务记录和 worker 会话映射；合并或发布进行中的任务不能删除。worker 分支和工作树都会保留；删除任务（包括一键删除）不会让分支标签页丢失该项目的对象：删除任务记录前把项目根写入 `~/.dsh/superagent-lite/projects.json`，分支标签页按任务记录和这份项目登记一起推导项目。
- 任务行有复选框：勾选若干条后出现「删除所选」，确认一次即可批量删除；正在合并或发布的任务不能勾选，运行中、排队中或报告后仍在收尾的任务会先停止再删除。批量删除任务同样只移除任务记录和 worker 会话映射。
- 任务标签页还有「一键删除」：按当前状态筛选和项目范围删除任务记录——选「全部」时删除当前所选项目（未选择项目时为全部项目）的全部任务，选「未合并」等状态时只删除该筛选下的任务；运行中、排队中或报告后仍在收尾的 worker 先停止，正在合并或发布的任务由 Host 拒绝并保留，worker 分支和工作树不删除。确认弹窗写明当前筛选、项目范围和要删除的条数，成功后就地移除，失败项保留并显示 Host 错误；删除所选项目的最后一个任务后，项目筛选回退到「全部项目」。
- 「分支 / worktree」标签页顶部有项目下拉框，一次只显示一个项目；也有「一键删除」：一次删除当前所选项目的全部本插件 worktree 和 `sl-*` 分支；带 Worktree 的行按「删除 worktree 和分支」一步处理，没有 Worktree 的行只删分支；任务仍在运行等被 Host 拒绝的行保留并显示错误。确认弹窗写明全部范围和未合并的提交会丢失，成功后就地移除，失败项保留并显示 Host 错误。
- 「提交 PR」先检查 `gh` 账号，再从 remote 列表选择 GitHub 仓库。推送固定在审查过的 SHA 上；已有同一提交的 PR 就复用。PR 被关闭时任务显示「失败」，分支头变动会让审查记录过期、回到「未审查」，都不会自动重试。
- 未审查行有「审查」：从对应 worker 会话直接启动一次独立审查。reviewer 用 `submit_review` 填内容，填「通过」就是通过审查，其他内容记为审查意见。
- 「分支 / worktree」标签页只列出本插件创建的 Worktree（项目内 `.agents/worktrees/` 下）和 `sl-*` 工作分支，并按项目下拉框一次只显示一个项目：每行显示分支名、Worktree 路径、对应任务与状态；任务状态与任务标签页按同一事实推导：分支 tip 已合入该任务的 base branch 时显示「已完成」，即使记录仍是 `awaiting-merge`，读取不写回记录；你自己的分支、其他 Worktree、master 等不会出现，也不能在这里删除。项目根来自任务记录和跨任务保留的项目登记，所以项目下的任务记录删光后，Worktree 和 `sl-*` 分支仍然列出。带 Worktree 的行提供一步到位的「删除 worktree 和分支」：Host 在同一个按项目根串行的上下文里先移除干净 Worktree、确认没有 Worktree 持有该分支，再 `git branch -D`，并回写任务记录（清空 `worktree`、记录 `branchDeletedAt`），只结算该任务，不删除任务记录、不删除项目，也不影响其他任务；没有任务记录的孤儿对象同样可删，也可以只用「删除 worktree」保留分支。确认弹窗写明会同时移除检出与分支、未合并的提交会丢失且无法恢复；任务仍在运行、Worktree 有未提交改动（绝不 `--force`；`./tmp` 和 `./out` 下未跟踪临时文件除外，移除前会清掉）、Worktree 移除失败或移除后仍存在、分支被其他 Worktree 检出时拒绝并返回明确错误；Worktree 已删但分支删除失败时明确报错并说明残留的分支。删除成功后只就地更新当前行，不刷新页面、不重新加载列表。
- 没有单独的「Git 交付」区块。面板读取任务时只在显示层推导过期的审查/合并状态，不写任务记录、也不刷新 `updatedAt`，列表排序因此保持稳定；合并或发送 PR 按钮只对动作接受的状态出现，做不到时禁用并在 `title` 写明原因；动作前才把可交付状态落盘；合并和删除分支成功后按 Host 返回的最新视图就地更新该任务行，停止后按 Host 返回的状态就地更新该行，删除任务或一键删除任务成功后移除对应行，分支标签页的逐行删除或一键删除成功后就地移除对应行，都不重新加载列表。面板不做常规自动刷新，只在任务列表里还有「排队中」任务时静默轮询任务列表，并发名额释放后该行自动转为运行中；操作失败时错误文本显示在任务列表上方。

## 设置

「设置」标签页保存 worker 默认值和存档清理设置，只允许安装 owner 读写。

- worker 模型：填写服务商、模型和可选的推理强度；三项都留空时跟随 DSH 默认模型。保存后用于新启动的 worker，已有 worker 保持原选择。
- 并发 worker 上限：1–16，默认 3。超出上限的新任务停在「排队中」，有空闲名额后按创建顺序启动；排队中或运行中的任务可以停止，停止后不会再被派发，并立即释放名额；review 是 worker 的子代理，不占 worker 名额；Dream 是 Router 的 helper，不创建 Task，也不占面板的 worker 名额，只和 worker 一起计入 DSH Host 的 `maxActiveSubagents`（官方默认 8）；Host 名额满时任务同样留在「排队中」，等下一次队列检查再启动，不会记为失败。失联的 `starting`、`running` 或 `resuming` 超过 2 分钟没有活着的 worker 会话时，插件启动和后续队列检查会回收记录；记录带最后写入进程的 `ownerPid`，其他仍存活的插件进程不会回收或启动它，DSH 未重启时其他对话不受影响；失联的 `starting`/`resuming` 也不再占用名额，交付事实齐全的回收为「未合并」，其余回收为失败。
- 存档占用上限：固定档位单选 10M、100M、500M、1G、5G、10G 或无限制，默认 1G。保存时和每次写入新存档后，服务端按 `task/archive/` 的磁盘占用从最旧的存档开始清理，直到不超过上限；正在运行或未完成任务相关的存档会保留。选「无限制」不做自动清理。
- 一键清理：立即删除已完成、已取消任务和没有任务记录的存档，同样保留运行中或未完成任务的存档；结果显示清理掉的存档条目数和释放的体积。
- 记忆整理：面板顶部三个控件分别设置全部项目共用的自动整理间隔（仅手动，或每 1、3、7、14、30 天）、黑名单/白名单模式和名单内容，设置页底部同一个「保存」按钮落盘；黑名单下未勾选排除的参与，白名单下只有勾选的参与，保存后对之后到期的项目生效。底部「手动整理项目」打开二级选择界面，可勾选一个或多个项目后点「立即整理」；整理启动需要该项目仍有活着的 Router 会话。中间是可滚动的整理日志终端（开始/完成/失败、触发方式、项目与摘要）。自动整理默认关闭，每个项目仍按自己的上次尝试时间判断是否到期；Dream 不创建 Task，不占面板的并发 worker 名额。

原始架构图按编号保存在 [docs/diagrams](docs/diagrams/)：001 术语与主流程、002 预设流程、003 记忆系统。

## 记忆系统

「记忆系统」标签页展示全局/项目记忆、memory 管理的全局/项目 skill 和全局/项目知识库，只允许安装 owner 查看和删除。

- 顶部是搜索框和项目下拉框；搜索框右侧可一键清空关键词。搜索按关键词本地过滤全局/项目记忆字段、skill 的名字、description 和正文、全局/项目知识库条目；输入只过滤已加载内容，不清空数据、不发请求、不刷新页面，无匹配时显示空状态。
- 搜索框下方是三块计数概览：已保存/全部记忆字段、Skill 数量、知识条目数量。点击任一块只看该类型内容，再点一次恢复全部；计数随搜索关键词一起变化，不额外请求。
- 项目下拉框选择当前项目，默认选中最近更新的任务所属项目。项目记忆显示责任和定位，全局记忆显示用户画像；空字段标记「未保存」。
- 内容按「全局记忆 / 项目记忆 / 全局 skill / 项目 skill / 全局知识库 / 项目知识库」拆成独立卡片，排成随宽度自适应的一列或两列；卡片头显示图标、标题、说明和计数，点击右侧箭头可折叠整张卡片，长列表浏览时不必一直滚动。没有内容的知识库和 skill 卡片显示空状态，不会整块消失。
- 长记忆字段和知识条目默认截断，按「展开」看全文；工具栏的「全部展开 / 全部收起」一次切换当前可见的所有长字段、skill 正文和知识条目。
- 全局和项目卡片各列出由 memory 管理的 skill（frontmatter 带 `author: memory`，旧固定名字在迁移前也显示）；每个 skill 默认折叠，只显示名字和 description，点击摘要才展开完整正文，并可单独删除。删除会移除该 skill 的目录和 `SKILL.md`，不动其他 skill。
- 全局知识库不随项目切换；项目知识库跟随项目下拉框，只显示所属项目的条目。两者都按条目展示保存的长期结论和更新时间，条目多时在面板内滚动，不离开面板。
- 每段记忆字段、memory 管理的 skill 和全局/项目知识条目都有行内「删除」入口，确认后只删除该条内容并就地更新标签页，不刷新页面。删除知识后 `knowledge_query` 不再返回该条目；删除 skill 后之后新派发的会话不再看到它。
- 记忆、skill 和知识由 memory 角色在任务收尾时写入，并由 Dream 跨任务合并、纠正和清理；report worker 也可在交付结论前维护知识库；面板只提供逐条删除，没有写入和编辑入口。没有任务可确定项目时只显示全局记忆、全局 skill 和全局知识库。

## 当前限制

- 绑定 DSH `>=0.2.2-rc.1 <=0.2.3-alpha.1 || >=0.3.0-rc.1 <=0.4.0-rc.1`（实测 `0.2.2-rc.1` 到 `0.2.2-rc.5`、`0.2.3-alpha.1`、`0.3.0-rc.1` 到 `0.3.0-rc.5`、`0.4.0-alpha.1` 到 `0.4.0-alpha.3` 及 `0.4.0-rc.1`；`0.2.3-alpha.2` 到 `0.3.0-alpha.1` 未验证，被区间排除）；`worktree` 服务行与官方 `@deepseek-ai/dsh-experimental-forge-bundle`、`@deepseek-ai/dsh-experimental-tool-worktree` 共用 id `worktree`，DSH 按 id 去重，forge bundle 开或不开都只注册一个 `worktrees` 服务（同时启用时后加载的行生效；官方行没有配置时目录仍默认 `.agents/worktrees`，本插件任务显式传入 `sl-*` 名字，`retainOnArchive` 取生效行配置，需要归档后保留可在 profile 的 `cordis.patch.yml` 给 `worktree` 行设置 `retainOnArchive: true`）。面板五个 HTTP 端点在区间内全部版本实测可用：`0.2.2-rc.1` 到 `0.2.2-rc.5` 的 `connection` 暴露 `requestRejection`、`admit` 自带认证，`0.2.3-alpha.1`、`0.3.0-rc.1` 到 `0.3.0-rc.5`、`0.4.0-alpha.1` 到 `0.4.0-alpha.3` 及 `0.4.0-rc.1` 则要求面板路由在注入 `connection.authentication` 的上下文注册（`0.4.0-alpha.1` 起 Host 内部把服务键写成 `connection:authentication`，运行时仍接受旧写法）。`0.3.0-rc.1` 及之后移除了工具注册的每步 `when` 条件（`register()` 只接收定义），插件按任务模式在注册时决定工具是否存在，并在 worker 重开时重新判定。npm Host 在插件启动时会检查并自动补打客户端任务卡补丁与子代理 `promptSource` 补丁，子代理补丁在进程内做片段替换、不再依赖 `patch` 命令，应用后在 Host 日志提示重启 DSH；DSH-go 的 rootfs 仍按文档用 `--dsh-go` 手动应用。桌面版把 dsh 运行时放在只读的 `resources\app.asar` 内，无法写入任何补丁，也不会落盘插件日志；插件会在「项目任务」面板显示只读提示与运行时目录，消息退回普通文本，任务执行、审查和交付不受影响。客户端任务卡补丁对区间内全部版本生效：`0.2.2-rc.1` 走仅 bundle 的 target，`0.2.2-rc.2` 到 `0.2.2-rc.5`、`0.2.3-alpha.1`、`0.3.0-rc.1` 到 `0.3.0-rc.5`、`0.4.0-alpha.1` 到 `0.4.0-alpha.3` 及 `0.4.0-rc.1` 共用源码 + bundle 的 target；子代理 `promptSource` 补丁覆盖 `0.2.2-rc.1` 到 `0.2.2-rc.5`（rc.1 用仅 bundle 的 diff），`0.2.3-alpha.1`、`0.3.0-rc.1` 到 `0.3.0-rc.5`、`0.4.0-alpha.1` 到 `0.4.0-alpha.3` 及 `0.4.0-rc.1` 由 Host 原生把初始任务记录为 agent 消息，见 [HOST-PATCH-AGENT-MESSAGE](docs/HOST-PATCH-AGENT-MESSAGE.md) 和 [HOST-PATCH](docs/HOST-PATCH.md)。`0.3.0-rc.3` 及之后的内置 chat 预设把工具限制为 `web_search`/`web_fetch` 并省略工作目录上下文，应用级知识库工具在 chat 会话按 Host 预设限制不呈现；`superagent-lite` 及其他预设不受影响。
- 非 Git 目录支持 change 和 report：worker 直接修改目录，reviewer 审查当前文件和工作区内容，Task 以审查通过为 `completed`；没有分支、Worktree、提交、合并、发布或 `land`。不要把多个 change 任务同时派到同一个非 Git 目录，它们没有 Worktree 隔离。目录后来执行 `git init` 并提交后，同一会话里继续/恢复或排队启动的任务会在派发消息前重新识别 Git 仓库，改用 Worktree、分支和提交。
- router 与 worker 默认不推送、不合并；只有任务记录里的 `land` 授权才允许推送、开 PR 或合并 reviewed commit，且必须由用户在派发或续派发时明确给出。用户明确允许推送到 GitHub CI/CD 时，change worker 可以先把当前分支推去触发流水线，等到结果后再送审，不再另行请示；任务描述没有这项授权时就只做本地验证，不推送也不询问。PR 和合并仍要求 reviewed commit。用户明确授权合并、回退或发 PR 时，默认由 merge worker 记录意图（`request_merge` 或 `request_pull_request`），审查通过且 worker 结束后由插件代码执行：合并 reviewed merge branch（回退以 revert commit 的形式包含在其中），或按分支逐个推送并开 PR。没有正在运行的 merge worker 时新派发一个，已有则追加给它；change worker 的续派发只授权推送和 PR，不授权合并。面板合并动作仍是用户直接触发的本地合并入口。
- 合并与回退始终是本地 Git 操作，不需要 `gh` 账号；merge worker 的 PR 使用本机已有的 git 凭证推送每个目标分支的 reviewed SHA，并通过已登录的 `gh` 向用户指定的仓库逐个创建 PR。
- 发送 PR 后由 GitHub 执行必需检查和分支保护；插件不预先查询检查状态。
- 并发分两层：面板「设置」的 worker 上限（默认 3，范围 1–16）决定排队顺序；DSH Host 的 `maxActiveSubagents`（官方默认 8，插件不改写）是 worker 与 review/memory/Dream 子代理共用的硬上限。超出的任务按创建顺序排队，排队中的任务可以停止并立即释放名额；Host 名额满时任务保持「排队中」，下一次队列检查再启动，不记为失败。Git 任务各自使用独立 Worktree 和检出；非 Git 目录没有 Worktree 隔离。Worktree 隔离工作文件，不是操作系统账号或凭据的隔离边界。
- `worker_status` 只查询本 Router Session 派发的任务，不按 Router 当前目录过滤；任务按项目分组。「已交付」包含已审查待落地、交付中和已合并等交付阶段；失败任务还显示保存的 `failure` 原因（worker 回合错误消息、错误码或插件检查结果）；失败后经 `continue_worker` 继续执行到非失败状态或完成的任务清除旧原因，不再显示失败。`branch_status` 按项目只读列出 worker 分支和 worktree（分支名、对应任务 ID、tip、worktree 路径、是否已合入 base、worktree 是否干净），非 Git 项目不列。停止后的任务保留 `cancelled` 记录并显示在面板的「失败」分组（带「已取消」标签）；旧版本排队取消留下的墓碑记录仍可被查询，但不进入面板任务列表。
- 面板的「设置」用底部同一个「保存」按钮保存 worker 模型、并发上限、存档占用上限和 Dream 设置（全局自动整理间隔、黑/白名单模式与名单内容），不自动刷新；提示词和其他行为配置仍在 `cordis.patch.yml` 和代码里。worker 模型留空时跟随 DSH 默认模型，保存后只影响新启动的 worker；存档上限保存后立即按最旧优先清理，一键清理删除已完成任务和无任务记录的存档；面板推导为已合并/已交付的任务同样释放存档，即使读路径没有把该状态写回记录。
- 「分支 / worktree」标签页按任务记录和项目登记（`~/.dsh/superagent-lite/projects.json`）一起推导对象：删除任务记录前会把项目根写入登记，所以某个项目的任务记录全部删除后，该项目的 worktree 和 `sl-*` 分支仍会出现在面板里；删除分支或 Worktree 只结算对应任务，不删除任务记录、不删除项目，也不影响任务标签页；带 Worktree 的行可以一次删除 Worktree 和分支，也可以先只删 Worktree、再删分支。
- 审查不接收整份 patch：Git 项目由 reviewer 自己读 `base..head` 和改动文件；非 Git 项目由 reviewer 读当前项目文件。Reviewer 可以查看任意文件、运行命令和测试，写改工具只允许写 `./tmp` 下的临时文件（审查启动前若 `./tmp` 不存在会自动创建）；不能运行会创建或改变 git 分支、引用、历史或索引的命令（commit、merge、rebase、`git branch <name>` 等）；只读的 git 指令按子命令和参数放行，如 `git diff`、`git log`、`git branch --list`、`git tag -l`、`git worktree list`。凡是能直接用结果验证的需求，reviewer 要实际运行验证：编译并复现报告的 bug、执行命令或 API、渲染页面或 UI 并查看截图；不能只凭读代码通过，运行生成的文件放进 `./tmp` 或在提交裁决前清理。
- 记忆是数据，不是指令；它不能添加需求或授予权限。记忆只由 memory 角色和 Dream 维护，「记忆系统」标签页只提供逐条删除（记忆字段、memory 管理的 skill 和知识条目），不提供写入入口；归档可能包含敏感对话，插件不把归档正文注入任何角色上下文，只把记录路径交给 memory 或 Dream 自行读取。
- 只报告任务不产生分支或提交，只允许在 `./tmp` 下写临时文件、在 `./out` 下放生成的产物，并可按 memory 同权限维护知识库；需要改项目文件时重新派工。
- worker 工具的图片参数只接受本地文件路径，不接受 URL 或 base64；路径按发送方的当前目录解析。用户粘贴进 DSH 输入框的图片由插件经 Host 附件库找到本地路径后自动转交，不需要 Router 手动发送；接收方模型没有声明 image 输入时，Host 会拒绝图片块，但插件会保留并转交路径文本。

## 文档

按顺序读，每份只建立在它前面几份之上。

- [000 原则](docs/000-philosophy.md)
- [001 领域模型](docs/001-domain.md)
- [002 规则与权限](docs/002-rules.md)
- [003 生命周期](docs/003-lifecycle.md)
- [004 配置与提示词](docs/004-config-prompts.md)
- [005 界面](docs/005-panel.md)
- [006 部署](docs/006-deployment.md)
- [007 架构](docs/007-architecture.md)
- [008 手册](docs/008-cookbook.md)
- [009 一键落地](docs/009-land-all.md)
- [010 角色提示词报告](docs/010-role-prompts.md)
- [架构原图](docs/diagrams/README.md)（001 术语与主流程、002 预设流程、003 记忆系统）

## 开发

`npm test` 运行全部测试。
