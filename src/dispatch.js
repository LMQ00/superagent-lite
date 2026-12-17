import { createHash, randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { createTask, listTasks, readTask, linkWorkerSession, updateTask } from './task-store.js'
import { initLanding, forgetLanding, landingAuthorizationRule, landingRule } from './landing.js'
import { enqueueWorker } from './launch-queue.js'
import { mergedBranchCommit, tipMergedInto } from './merge.js'
import { runCommand } from './process.js'
import { validateDispatchArguments } from './validation.js'
import { attachmentPathLines, collectUserAttachments } from './input-attachments.js'
import { isUntrackedScratchChange } from './tmp-write.js'
import { isPullRequestMergeTask } from './worker-prompt.js'

const TASK_ID = /^[a-f0-9]{16}$/
const ACTIVE_MERGE_STATUSES = new Set(['starting', 'running', 'resuming'])
const RUNNING_STATUSES = new Set(['queued', 'starting', 'running', 'resuming', 'publishing', 'merging'])
const PLUGIN_WORKTREE_DIR = '.agents/worktrees'

// Two merge workers for one project would land into the same checkout at once, so
// merge dispatches for a router and project queue behind each other. A request
// that arrives while a merge task is active is appended to that worker instead.
const mergeDispatchQueues = new Map()
// Parallel dispatches to one project would otherwise check the checkout and
// stash its changes at the same time.
const stashQueues = new Map()

function serializeByKey(queues, key, operation) {
  const previous = queues.get(key) ?? Promise.resolve()
  const current = previous.catch(() => {}).then(operation)
  queues.set(key, current)
  return current.finally(() => {
    if (queues.get(key) === current) queues.delete(key)
  })
}

class MergeWorkerUnavailable extends Error {}

async function activeMergeTask(ctx, parentSessionId, projectRoot) {
  const tasks = await listTasks()
  return tasks.find(task =>
    task.mode === 'merge' &&
    task.parentSessionId === parentSessionId &&
    task.projectRoot === projectRoot &&
    ACTIVE_MERGE_STATUSES.has(task.status) &&
    typeof task.workerSessionId === 'string' &&
    (!ctx.agents || Boolean(ctx.agents.get(task.workerSessionId))))
}

function operationField(operation) {
  return operation === 'revert' ? 'revertBranches' : 'mergeBranches'
}

function otherOperationField(operation) {
  return operation === 'revert' ? 'mergeBranches' : 'revertBranches'
}

function appendedMergeMessage({ task, operation, targets, added, baseBranch, land }) {
  const action = operation === 'revert' ? 'revert' : operation === 'pull-request' ? 'pull request' : 'merge'
  const targetLabel = operation === 'revert'
    ? "The task's recorded revert targets are now, in order:"
    : operation === 'pull-request'
      ? "The task's recorded pull request targets are now, in order:"
      : "The task's recorded merge targets are now, in order:"
  const lines = [
    'You are the merge worker.',
    '',
    `A new ${action} request was appended to this running merge task. Keep this task${operation === 'pull-request' ? '' : ' and its worktree'}; do not start another worker or handle a branch outside the task's recorded ${action} targets.`,
    '',
    'Appended request:',
    task,
    '',
    targetLabel,
    ...targets.map(branch => added.includes(branch) ? `- ${branch} (new)` : `- ${branch}`),
    '',
  ]
  if (added.length > 0 && operation === 'revert') {
    lines.push(
      "Call revert_branch for each added target, after the targets you already reverted; it undoes that branch's merge commit in your worktree branch.",
      'If it reports a conflict, resolve it, stage the files, run git -c core.editor=true revert --continue, run the relevant tests, and request review again so the reviewed commit includes the revert.',
      "Call request_merge again if it is still the recorded delivery. This task's other recorded targets keep their operation; handle only the new revert targets now.",
      '',
    )
  } else if (added.length > 0 && operation === 'pull-request') {
    lines.push(
      "Call request_pull_request again with the repository named in the added request; the plugin pushes each recorded target branch separately and opens one pull request per branch after checking each branch's approved review. Do not merge or combine the added targets into one branch for a pull request.",
      'If the running task already merged a target branch into its worktree branch, report BLOCKED instead of combining targets for a pull request; one pull request covers one branch.',
      '',
    )
  } else if (added.length > 0) {
    lines.push(
      'Call merge_branch for each added target after the targets you already merged, and call request_merge again if it is still the recorded delivery.',
      'If you already committed or requested review for the earlier targets, merge the added targets into your worktree branch, resolve any conflicts, commit, run the relevant tests, and request review again so the reviewed commit includes them.',
      '',
    )
  } else if (operation === 'revert') {
    lines.push('No revert target was added; do not revert another branch. Continue with the recorded targets.', '')
  } else if (operation === 'pull-request') {
    lines.push('No target was added; do not prepare another pull request. Continue with the recorded targets.', '')
  } else {
    lines.push('No target was added; do not merge another branch. Continue with the recorded targets.', '')
  }
  lines.push(
    `- ${landingRule(land, baseBranch, operation === 'pull-request' ? 'pull-request' : 'merge')}`,
    `- ${landingAuthorizationRule()}`,
    '',
    'This appended request is the only authoritative instruction for applying it; the original requirements are in the earlier conversation. Do not redo completed work.',
  )
  return lines.join('\n')
}

async function appendMergeRequest(ctx, parent, task, { text, operation, branches, images, files, paths, signal }) {
  const field = operationField(operation)
  const otherField = otherOperationField(operation)
  const recorded = Array.isArray(task[field]) ? task[field] : []
  const added = branches.filter(branch => !recorded.includes(branch))
  const followUp = {
    id: randomUUID(),
    text,
    at: new Date().toISOString(),
    ...(images.length > 0 ? { images: images.map(block => block.attachment) } : {}),
    ...(files.length > 0 ? { files: files.map(block => block.attachment) } : {}),
    ...(paths.length > 0 ? { attachmentPaths: paths } : {}),
  }
  let targets
  let updated
  try {
    updated = await updateTask(task.id, latest => {
      if (latest.mode !== 'merge' || latest.parentSessionId !== parent.session.id || !ACTIVE_MERGE_STATUSES.has(latest.status)) {
        throw new MergeWorkerUnavailable('The merge worker settled before the request was appended')
      }
      const current = Array.isArray(latest[field]) ? latest[field] : []
      const conflict = added.find(branch => Array.isArray(latest[otherField]) && latest[otherField].includes(branch))
      if (conflict) {
        throw new Error(`The branch "${conflict}" is already a ${operation === 'revert' ? 'merge' : 'revert'} target of this task; finish that request instead of reversing it in the same worker`)
      }
      const pullRequestTask = isPullRequestMergeTask(latest)
      if (operation === 'pull-request' && !pullRequestTask) {
        throw new Error('The running merge task records a merge or revert; wait for it to finish or stop it before dispatching pull requests as a new merge task')
      }
      if (operation === 'revert' && pullRequestTask) {
        throw new Error('The running merge task records pull requests; a revert is delivered by merging, so wait for it to finish and dispatch the revert as a new merge task')
      }
      if (operation === 'merge' && pullRequestTask) {
        throw new Error('The running merge task records pull requests; wait for it to finish and dispatch the merge as a new merge task')
      }
      targets = [...current, ...added.filter(branch => !current.includes(branch))]
      return {
        [field]: targets,
        followUps: [...(latest.followUps ?? []), followUp],
      }
    })
  } catch (error) {
    if (error instanceof MergeWorkerUnavailable) return undefined
    throw error
  }
  const message = [
    appendedMergeMessage({ task: text, operation, targets, added, baseBranch: task.baseBranch, land: task.land === true }),
    ...(paths.length > 0 ? ['', attachmentPathLines(paths).trimEnd()] : []),
  ].join('\n')
  try {
    await ctx.subagents.sendMessage(parent, task.workerSessionId, [{
      type: 'text',
      text: message,
    }, ...files, ...images], { signal })
  } catch (error) {
    await updateTask(task.id, latest => ({
      [field]: (latest[field] ?? []).filter(branch => !added.includes(branch)),
      followUps: (latest.followUps ?? []).filter(item => item.id !== followUp.id),
    })).catch(() => {})
    throw error
  }
  return updated
}

// A merge or revert target is either a branch named in the input or a task ID
// whose worker branch the user named. Resolve task IDs through this router's own
// records so a worker cannot be pointed at another Session's or Project's branch.
async function resolveOperationBranches(ctx, agent, projectRoot, baseBranch, targets, signal, operation) {
  const label = operation === 'revert' ? 'Revert' : 'Merge'
  const branches = []
  for (const target of targets) {
    let branch = target
    if (TASK_ID.test(target)) {
      const record = await readTask(target)
      if (!record || record.parentSessionId !== agent.id || record.projectRoot !== projectRoot) {
        throw new Error(`${label} target task ${target} does not belong to this router Session and project`)
      }
      if (!record.worktree?.branch) throw new Error(`${label} target task ${target} has no worker branch`)
      branch = record.worktree.branch
    }
    if (branch === baseBranch) throw new Error('The base branch cannot be a merge target')
    try {
      await runCommand(ctx, ['rev-parse', '--verify', `refs/heads/${branch}^{commit}`], projectRoot, signal)
    } catch {
      throw new Error(`The ${label.toLowerCase()} target branch "${branch}" was not found`)
    }
    if (!branches.includes(branch)) branches.push(branch)
  }
  return branches
}

function resolveMergeBranches(ctx, agent, projectRoot, baseBranch, targets, signal) {
  return resolveOperationBranches(ctx, agent, projectRoot, baseBranch, targets, signal, 'merge')
}

// A revert undoes a branch that is already in the revision the worker will
// build on, so every target must have a merge commit there. The check runs
// against the running worker's base when a request is appended: a branch merged
// after that worker started is not in its branch and cannot be reverted by it.
async function assertRevertTargetsMerged(ctx, branches, revision, projectRoot, signal, label) {
  for (const branch of branches) {
    if (!await mergedBranchCommit(ctx, revision, branch, projectRoot, signal)) {
      throw new Error(`The revert target branch "${branch}" is not merged into ${label}; only a branch merged with a merge commit can be reverted`)
    }
  }
}

// Saying "merge" without naming branches means every unmerged worker branch in
// the project, oldest first. Only this plugin's task branches qualify: a user's
// own branches are merged only when named explicitly.
async function unmergedWorkerBranches(ctx, projectRoot, baseBranch, signal) {
  const baseTip = await runCommand(ctx, ['rev-parse', '--verify', `refs/heads/${baseBranch}^{commit}`], projectRoot, signal)
  const tasks = (await listTasks())
    .filter(task => task.projectRoot === projectRoot && !RUNNING_STATUSES.has(task.status))
    .sort((left, right) => (left.createdAt ?? '').localeCompare(right.createdAt ?? ''))
  const branches = []
  for (const task of tasks) {
    const branch = task.worktree?.branch
    if (typeof branch !== 'string' || !branch || branch === baseBranch || branches.includes(branch)) continue
    const tip = await runCommand(ctx, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`], projectRoot, signal)
      .catch(() => undefined)
    if (!tip) continue
    // worker_status uses the same ancestor check for its project inventory.
    const merged = await tipMergedInto(ctx, projectRoot, tip, baseTip, signal)
    if (!merged) branches.push(branch)
  }
  return branches
}

// The project path is the task's identity in the panel, so a path inside a git
// repository is stored as that repository's root. A plain directory is stored
// as the given absolute path.
async function projectRootFor(ctx, project, signal) {
  const directory = resolve(project)
  try {
    return { projectRoot: resolve(await runCommand(ctx, ['rev-parse', '--show-toplevel'], directory, signal)), git: true }
  } catch {
    return { projectRoot: directory, git: false }
  }
}

async function projectFacts(ctx, projectRoot, git, signal) {
  if (!git) return { projectRoot, git: false }
  const baseCommit = await runCommand(ctx, ['rev-parse', '--verify', 'HEAD^{commit}'], projectRoot, signal)
  const baseBranch = await runCommand(ctx, ['symbolic-ref', '--quiet', '--short', 'HEAD'], projectRoot, signal)
  return { projectRoot, git: true, baseCommit, baseBranch }
}

// A worker starts from its base commit in a separate worktree, so uncommitted
// changes in the Router's project checkout do not travel with it. Stash them
// instead of refusing the dispatch, and report the files so the Router can tell
// the user what moved. The plugin's own worktrees are never stashed.
async function stashCheckout(ctx, projectRoot, taskId, signal) {
  return serializeByKey(stashQueues, projectRoot, async () => {
    const dirty = await runCommand(ctx, ['status', '--porcelain', '--untracked-files=all'], projectRoot, signal)
    const lines = dirty.split('\n').filter(Boolean)
    const changes = lines.filter(line => !line.slice(3).startsWith(`${PLUGIN_WORKTREE_DIR}/`))
    if (!changes.some(line => !isUntrackedScratchChange(line))) return undefined
    await runCommand(ctx, [
      'stash', 'push', '--include-untracked',
      '-m', `superagent-lite dispatch ${taskId}`,
      '--', '.', `:(exclude)${PLUGIN_WORKTREE_DIR}`,
    ], projectRoot, signal).catch(error => {
      throw new Error(`Could not stash uncommitted changes in the project checkout before dispatching: ${error.message}`)
    })
    return changes.map(line => line.slice(3))
  })
}

export function createDispatchTool(ctx) {
  return {
    name: 'dispatch_worker',
description: 'Start one worker for one new task, or append a merge, revert, or pull-request request to the running merge worker of the same project. Calls in the same turn run in parallel.\n\nOne call creates one Task record and worker Session; mode=answer creates neither and returns delegated=false. The plugin resolves the project root, records the Task, and starts or queues the worker within the concurrency limit. When the project checkout has uncommitted changes, dispatch stashes them with git stash (untracked files included; ignored files and .agents/worktrees stay in place), returns stashedFiles, and the router tells the user the changes are in the stash and can be restored with git stash pop. A new task gets its own worker even when it touches files a running worker is changing; separate worktrees keep the edits apart and merge refuses conflicts.\n\nFor mode=merge, when a merge worker is already running for this project, the request is appended to it instead of starting a second one; when the user names no branches, every unmerged worker branch is used, and a revert never guesses targets.\n\nReturns the Task ID, worker Session ID, status, project, mode, and appended or stashedFiles when applicable.',

    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        mode: { type: 'string', enum: ['change', 'report', 'answer', 'merge'], description: 'Required. change: only when project files must change; report: any other task that needs a worker without changing project files—a question that needs the repository checked, a command run, or a fact verified, or an explicit request to investigate, diagnose, compile, build, or run a command—checked read-only, with scratch files under ./tmp and artifacts under ./out allowed and web search, page reads, and read-only commands permitted, returning a conclusion; the worker may also write the knowledge base, and a request to add, correct, or delete knowledge-base entries is report work too; answer: answer directly without a worker or task when the input is not a task—a concern, comment, evaluation, statement of information, or a question this conversation or your knowledge already answers without verification; ask one clarifying question only when needed; merge: after the user authorizes landing, request merging delivered branches, reverting branches already merged into the base, or opening pull requests; a compatible running merge task receives the request, otherwise the plugin starts a new merge worker. The operation is recorded and the plugin performs delivery after review.' },
        title: { type: 'string', description: 'Required for mode=change, report, or merge: short task title, 1-120 characters.' },
        worktreeName: { type: 'string', description: 'For mode=change or merge, required: the worker branch and worktree name: 1–4 short English words in lowercase kebab-case, at most 32 characters, e.g. fix-plan-color. Translate Chinese titles into English; no Chinese, pinyin, or generic names.' },
        project: { type: 'string', description: 'For mode=change, report, or merge, required: the project root as an absolute path, exactly the value the project task panel uses to filter projects. The worker belongs to this project, so its memory, skills, and knowledge are scoped to it; another project than the Router directory is allowed. For mode=answer it must be omitted.' },
        task: { type: 'string', description: 'Required for mode=change, report, or merge: one self-contained prompt for the worker, 1-20,000 characters. Decide from the input alone; do not inspect the repository. Start with the user\'s original request copied verbatim—do not correct, rewrite, summarize, or omit it—then add only the context a worker without this conversation needs to understand it: what the request refers to, which part of the input this task owns, and decisions already made. Do not add features, requirements, or a plan the user did not state, and do not repeat the worker\'s own rules.' },
        branches: { type: 'array', items: { type: 'string' }, description: 'For mode=merge: at most 20 targets. Optional when operation is merge; omit it when the user did not name branches so every unmerged worker branch in the project is used, and name branches or 16-character task IDs only when the user named them. For mode=merge with operation=revert: required, and each target must already be merged into the base branch. Merge order applies to merge only.' },
        operation: { type: 'string', enum: ['merge', 'revert', 'pull-request'], description: 'For mode=merge: merge (the default) merges the branches in branches into the base branch; revert undoes the merge of each branch in branches, and those branches must already be merged into the base branch; pull-request opens one pull request per target branch without merging them, creating a worktree, committing, or reviewing. Do not pass it for other modes.' },
        land: { type: 'boolean', description: 'For mode=change: true only when the user\'s own input explicitly authorizes pushing the assigned branch (including pushing it to trigger GitHub CI/CD) or opening a pull request; for mode=merge: required true and limited to merging, reverting, or opening pull requests for the recorded targets; for mode=report: omit it, report tasks cannot land. Omit or set false otherwise.' },
      },
      required: ['mode'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          delegated: { type: 'boolean' },
          mode: { type: 'string' },
          taskId: { type: 'string' },
          workerSessionId: { type: 'string' },
          status: { type: 'string' },
          project: { type: 'string' },
          appended: { type: 'boolean' },
          operation: { type: 'string' },
          stashedFiles: { type: 'array', items: { type: 'string' } },
        },
        required: ['delegated', 'mode'],
      },
      render: (_args, value) => {
        const stashed = Array.isArray(value.stashedFiles) && value.stashedFiles.length > 0
          ? ` Stashed uncommitted changes before dispatch: ${value.stashedFiles.join(', ')}. Restore them with git stash pop.`
          : ''
        return [{
          type: 'text',
          text: (!value.delegated
            ? 'No worker started; answered this turn directly.'
            : value.appended
              ? `${value.operation === 'revert' ? 'Revert' : value.operation === 'pull-request' ? 'Pull request' : 'Merge'} request appended to the running merge worker ${value.workerSessionId} for task ${value.taskId}; status ${value.status}.`
              : value.status === 'queued'
                ? `Worker queued for ${value.project}; task ${value.taskId}; session ${value.workerSessionId}.`
                : `Worker started for ${value.project}; task ${value.taskId}; session ${value.workerSessionId}.`) + stashed,
        }]
      },
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      if (!exec.agent) throw new Error('dispatch_worker requires an Agent session')
      const decision = validateDispatchArguments(args)
      if (!decision.delegate) return { delegated: false, mode: decision.mode }
      const { title, worktreeName, project, task: taskText, mode, land, branches, operation } = decision

      const id = createHash('sha256').update(JSON.stringify([exec.agent.id, exec.callId])).digest('hex').slice(0, 16)
      const cwd = ctx.workingDirectory.get(exec.agent.session)
      const { projectRoot, git: isGit } = await projectRootFor(ctx, project, exec.signal)
      const existing = await readTask(id)
      if (existing) {
        if (existing.parentSessionId !== exec.agent.session.id || resolve(existing.projectRoot) !== projectRoot) {
          throw new Error('Task id is already owned by another Session or project')
        }
        if (existing.status !== 'starting' && existing.status !== 'failed') {
          return { delegated: true, mode: existing.mode, taskId: id, workerSessionId: existing.workerSessionId, status: existing.status, project: existing.projectRoot }
        }
        throw new Error(`Dispatch ${id} is already being established; inspect the task board before retrying`)
      }

      const { git, baseCommit, baseBranch } = await projectFacts(ctx, projectRoot, isGit, exec.signal)
      if (!git && mode === 'merge') throw new Error('Merge tasks require a git repository')
      if (!git && land) throw new Error('Landing requires a git repository; this project is not under git')
      let mergeBranches
      let revertBranches
      if (mode === 'merge') {
        if (operation === 'revert') {
          revertBranches = await resolveOperationBranches(ctx, exec.agent, projectRoot, baseBranch, branches, exec.signal, 'revert')
          if (revertBranches.length === 0) throw new Error('There are no merged branches to revert in this project')
        } else {
          mergeBranches = await resolveMergeBranches(
            ctx, exec.agent, projectRoot, baseBranch,
            branches === undefined ? await unmergedWorkerBranches(ctx, projectRoot, baseBranch, exec.signal) : branches,
            exec.signal,
          )
          if (mergeBranches.length === 0) {
            throw new Error(operation === 'pull-request'
              ? 'There are no unmerged worker branches to open pull requests for in this project'
              : 'There are no unmerged worker branches to merge in this project')
          }
        }
      }
      const inputAttachments = await collectUserAttachments(ctx, exec.agent.session, {
        cwd, projectRoot, signal: exec.signal,
      })
      const stashedFiles = git ? await stashCheckout(ctx, projectRoot, id, exec.signal) : undefined
      const workerSessionId = randomUUID()
      const taskRecord = {
        id,
        title,
        ...(worktreeName ? { worktreeName } : {}),
        task: taskText,
        mode,
        land,
        ...(land ? { landAuthorizedAt: new Date().toISOString(), landAuthorizedVia: 'dispatch' } : {}),
        ...(mode === 'merge' ? { mergeOperation: operation } : {}),
        ...(mergeBranches ? { mergeBranches } : {}),
        ...(revertBranches ? { revertBranches } : {}),
        ...(inputAttachments.images.length > 0 ? { images: inputAttachments.images.map(block => block.attachment) } : {}),
        ...(inputAttachments.files.length > 0 ? { files: inputAttachments.files.map(block => block.attachment) } : {}),
        ...(inputAttachments.paths.length > 0 ? { attachmentPaths: inputAttachments.paths } : {}),
        parentSessionId: exec.agent.session.id,
        projectRoot,
        ...(git ? { baseCommit, baseBranch } : { git: false }),
        workerSessionId,
        status: 'queued',
        createdAt: new Date().toISOString(),
      }
      const start = async () => {
        if (!await createTask(taskRecord)) throw new Error(`Task ${id} already exists`)
        initLanding(taskRecord)

        try {
          await linkWorkerSession(id, workerSessionId)
          await enqueueWorker(ctx, taskRecord, exec.agent)
        } catch (error) {
          forgetLanding(id)
          await updateTask(id, {
            status: 'failed',
            failure: error instanceof Error ? error.message : String(error),
            finishedAt: new Date().toISOString(),
          })
          throw error
        }

        const started = await readTask(id)
        if (started?.status === 'failed') {
          forgetLanding(id)
          throw new Error(started.failure ?? 'The worker could not be started')
        }
        return { delegated: true, mode, ...(operation ? { operation } : {}), ...(stashedFiles ? { stashedFiles } : {}), taskId: id, workerSessionId, status: started?.status ?? 'queued', project: projectRoot }
      }

      if (mode !== 'merge') return start()
      return serializeByKey(mergeDispatchQueues, `${exec.agent.session.id}\0${projectRoot}`, async () => {
        const running = await activeMergeTask(ctx, exec.agent.session.id, projectRoot)
        if (running && operation === 'revert') {
          const workerBase = running.worktree?.baseCommit ?? running.baseCommit
          try {
            await assertRevertTargetsMerged(
              ctx, revertBranches, workerBase, projectRoot, exec.signal,
              `the running merge worker's base commit ${workerBase}`,
            )
          } catch (error) {
            throw new Error(`${error.message}. The branch was merged after this worker started; wait for it to finish and dispatch the revert as a new merge task`)
          }
        }
        const appended = running && await appendMergeRequest(ctx, exec.agent, running, {
          text: taskText,
          operation,
          branches: operation === 'revert' ? revertBranches : mergeBranches,
          images: inputAttachments.images,
          files: inputAttachments.files,
          paths: inputAttachments.paths,
          signal: exec.signal,
        })
        if (appended) return {
          delegated: true,
          mode: 'merge',
          operation,
          ...(stashedFiles ? { stashedFiles } : {}),
          taskId: appended.id,
          workerSessionId: appended.workerSessionId,
          status: appended.status,
          project: appended.projectRoot,
          appended: true,
        }
        if (operation === 'revert') {
          await assertRevertTargetsMerged(ctx, revertBranches, baseCommit, projectRoot, exec.signal, 'the base branch')
        }
        return start()
      })
    },
  }
}
