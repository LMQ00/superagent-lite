# 008 手册

这份手册给 Worker 增加一个只读工具 `read_task`，让 Worker 能确认自己 Task 的标题、Project、基础分支和状态。它用到 [001 领域模型](001-domain.md) 的 Task 与 Worker Session，[002 规则与权限](002-rules.md) 的工具准入，[003 生命周期](003-lifecycle.md) 的 Worker 阶段，以及 [007 架构](007-architecture.md) 的 Host 入口、工具注册和依赖规则。

## 映射

| 概念 | 这里对应什么 |
| --- | --- |
| Task | 工具只读当前 Task 记录，不写状态 |
| Worker Session | 工具在 `index.js` 为该 Task 注册，并用闭包里的 `agent` 校验调用者 |
| Worktree | 工具只对当前 Worker 注册（`candidate === agent`）；Worktree 和 Task 状态由 execute 校验，冻结由工具守卫统一拒绝 |
| Review / Reviewer | Reviewer 继承 Worker 工具集，但 helper 守卫只放行审查白名单；`read_task` 不在白名单内 |
| Panel | 不新增端点，面板不感知这个工具 |
| 工具命名 | `read_task`，小写下划线，与现有工具命名一致 |

## 1. 写工具工厂

写到 `src/read-task.js`。工厂接收 Worker agent、Task ID 和可替换的读取函数；默认读取 `taskForSession`。

```js
import { taskForSession } from './task-store.js'

export function createReadTaskTool(agent, taskId, read = taskForSession) {
  return {
    name: 'read_task',
    description: 'Read the Task assigned to this worker: title, project, base branch and status.',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          projectRoot: { type: 'string' },
          baseBranch: { type: 'string' },
          status: { type: 'string' },
        },
        required: ['id', 'title', 'projectRoot', 'baseBranch', 'status'],
      },
      render: (_args, value) => [{ type: 'text', text: `${value.id}: ${value.status}` }],
    },
    async execute(_args, exec) {
      if (exec.agent !== agent) throw new Error('This tool belongs to another worker')
      const task = await read(taskId, agent.id)
      if (!task || task.status !== 'running') throw new Error('This worker has no running task')
      return {
        id: task.id,
        title: task.title,
        projectRoot: task.projectRoot,
        baseBranch: task.baseBranch,
        status: task.status,
      }
    },
  }
}
```

- **身份从闭包来。** `agent` 和 `taskId` 在注册时绑定，不从模型参数读取；`exec.agent !== agent` 拒绝其他 Session。
- **状态门槛与现有工具一致。** 只允许 `running`，与 `create_worktree`、`review_worker_commit` 的 Task 状态检查一致（`src/worktree-tool.js:27`、`src/review.js:49-59`）。
- **输出只含公开字段。** 不返回需求全文、Review findings 或失败原因；Task 记录里这些字段不进入返回值。
- **不写记录。** 工具只调用 `taskForSession` 读取，不调用 `updateTask`。

## 2. 在 Worker Session 上注册

改 `index.js`。文件顶部加入 import：

```js
import { createReadTaskTool } from './src/read-task.js'
```

在消息工具注册之前加入：

```js
const readTask = registerConditional(createReadTaskTool(agent, task.id), ({ agent: candidate }) => candidate === agent)
```

把 `readTask` 加进 `workers.set` 的 dispose 列表，与现有工具一起释放（`index.js:386-393`）。

- **用 `registerConditional`，不要直接传 `when`。** 旧 Host 的 `register(definition, { when })` 会在每个 step 求值；`0.3.0-rc.1`、`0.3.0-rc.2`、`0.3.0-rc.3` 和 `0.3.0-rc.4` 的 `register()` 只接收定义，第二个参数被忽略，直接传 `when` 会让不该出现的工具一直可见。helper 在注册时判定一次，并把旧 Host 的每步 `when` 一并交出去；条件变化时（例如非 git 任务后来改用 worktree）由 `reopenWorker` 重新判定（`index.js:330-344`）。
- **条件只校验调用者。** 用 `candidate === agent`，不检查 Worktree，也不判断冻结；参考现有的 `review_worker_commit` / `message_router`，工具可以提前可见，由 execute 校验 Worktree 和状态。冻结由工具守卫统一拒绝（`index.js:295-320`）。
- **模式决定工具是否存在。** report 任务的 `report_task` / `knowledge_write`（不注册 `message_router`）、merge 任务的 `merge_branch` / `revert_branch` / `request_pull_request` 等都在激活时按 Task 模式判定，不在工具内部再判断。
- **注册位置在 `activate` 内。** `agent/created`、重载后的存活 agent 扫描和 `session/event` 兜底都走同一条路径，该路径已经完成 Task 归属核对；不要把工具注册到 `router.js`。
- **不要另建全局工具。** 工具只能看到闭包绑定的那个 Task，避免 `read_task` 变成跨 Task 读取入口。

## 3. 注册与构建入口

| 事项 | 做法 |
| --- | --- |
| 源码位置 | `src/read-task.js`，`package.json` 的 `files` 已包含整个 `src` |
| 导出 | 不需要新增 `package.json` export；这是 bundle 内部模块 |
| 捆绑配置 | `cordis.patch.yml` 不改；没有新的工具行或预设 |
| 重启 | 重载 bundle 或重启 DSH Web；运行中的 Worker 不会自动获得新工具 |
| Reviewer | 不改 helper 白名单；Reviewer 仍只能用 `structured_output`、`read`、`read_image`、`glob`、`grep`、`bash`、`pwsh`（`src/helper-guard.js:29`） |

## 4. 测试

写到 `test/read-task.test.js`。

```js
import assert from 'node:assert/strict'
import test from 'node:test'
import { createReadTaskTool } from '../src/read-task.js'

const agent = { id: 'worker-1' }
const task = {
  id: 'a'.repeat(16), title: 'Change',
  projectRoot: '/repo', baseBranch: 'main', status: 'running',
  task: 'requirements', review: { findings: 'internal' },
}

test('returns only public task fields to its own running worker', async () => {
  const tool = createReadTaskTool(agent, task.id, async () => task)
  const value = await tool.execute({}, { agent })
  assert.deepEqual(value, {
    id: task.id, title: 'Change',
    projectRoot: '/repo', baseBranch: 'main', status: 'running',
  })
})

test('refuses another agent, a settled task and a missing task', async () => {
  const tool = createReadTaskTool(agent, task.id, async () => task)
  await assert.rejects(tool.execute({}, { agent: { id: 'other' } }), /another worker/)

  const settled = createReadTaskTool(agent, task.id, async () => ({ ...task, status: 'awaiting-merge' }))
  await assert.rejects(settled.execute({}, { agent }), /no running task/)

  const missing = createReadTaskTool(agent, task.id, async () => undefined)
  await assert.rejects(missing.execute({}, { agent }), /no running task/)
})
```

至少覆盖以下几条：

1. 自己的、状态为 `running` 的 Task 返回公开字段。
2. 其他 agent 被拒绝。
3. 非 `running` 的 Task 被拒绝。
4. Task 不存在时被拒绝。
5. 返回值不含需求全文和 Review 内容。

运行单文件测试：

```bash
node --test test/read-task.test.js
```

看到 `pass 2`、`fail 0` 后，再运行完整测试：

```bash
npm test
```

完整测试以 `fail 0` 结束才算接通。

## 附件与文件路径

Router 不再通过工具参数手动传图：用户直接发送的本地文件路径、粘贴进 DSH 输入框的图片和上传的文件由代码从当前回合的用户消息自动提取，记入 Task 的 `attachmentPaths`、`files`、`images`，再随首条消息、续派消息和审查请求发送。例如，用户在输入里写：

```
按 /home/me/docs/layout-bug.png 修复布局，并参考 /home/me/docs/spec.md。
```

Router 只需正常派发：

```js
dispatch_worker({ mode: 'change', project: '/home/me/web', title: 'Fix layout', worktreeName: 'fix-layout', task: '按截图修复布局并参考规格。' })
```

worker 会收到这两个绝对路径；图片路径还会作为图片块送达，审查请求也会自动带上它们。worker 自己生成的截图仍可用 `imagesParameter` 附加：

```js
message_router({ message: 'COMPLETED；截图见附件。', images: ['artifacts/result.png'] })
review_worker_commit({ images: ['artifacts/before.png', 'artifacts/after.png'] })
```

- 用户输入附件由 `src/input-attachments.js` 处理；文本路径只接受存在的普通文件，相对路径先按 Router 当前目录、再按目标项目根解析（`src/input-attachments.js:108-205`）。
- 粘贴图片用 `ctx.attachments.imageHostPath` 找 Host 本地路径，上传文件用 `fileHostPath`；文本里的图片路径交给 `imageBlocks` 保存并校验格式（`src/message-images.js:54-90`）。
- worker 工具的 `imagesParameter` 值必须是本地 PNG/JPEG/WebP/GIF 路径；URL、base64 和 GUI 上传的附件不会被接受。
- 单条消息的图片数量和总字节数受 Host `imageLimits` 约束；worker 图片缺文件、格式不支持或附件保存失败时整次工具调用失败，不发送半条消息。
- 目标模型必须声明 image 输入才能收图片块；Host 在投递时检查，失败报 `MODEL_DOES_NOT_SUPPORT_IMAGES` 或 `Model "<model>" does not support image input.`。路径文本仍会送达。

## 5. 检查清单

1. `src/read-task.js` 只读 Task，不写记录。
2. `index.js` 在 `activate` 内用 `registerConditional` 注册（`agent/created` 与重载后的重放共用），条件只校验调用者是本 Worker。
3. `readTask` 已加入 dispose 列表。
4. 没有新增包导出、bundle 配置或 helper 白名单。
5. 测试覆盖身份、状态、缺失 Task 和字段范围。
6. 重载 bundle 后，在 change 任务的 Worktree 内调用 `read_task`，返回当前 Task 的公开字段。
