import { listTasks } from './task-store.js'
import { deleteWorkerBranch, deleteWorkerBranchOnly, deleteWorkerWorktreeAndBranch, parseWorktrees } from './merge.js'
import { runCommand } from './process.js'
import { validateRemoveArguments } from './validation.js'

const TASK_ID = /^[a-f0-9]{16}$/
const RUNNING_STATUSES = new Set(['queued', 'starting', 'running', 'resuming', 'publishing', 'merging'])
const PLUGIN_BRANCH = /^sl-/
const PLUGIN_WORKTREE = '.agents/worktrees/'

function isPluginWorktree(projectRoot, path) {
  const root = projectRoot.replace(/[\\/]+$/, '')
  return typeof path === 'string' && path.startsWith(`${root}/${PLUGIN_WORKTREE}`)
}

function taskOwningBranch(tasks, projectRoot, branch) {
  return tasks.find(task =>
    task.projectRoot === projectRoot &&
    typeof task.worktree?.branch === 'string' &&
    task.worktree.branch === branch)
}

// Removing a branch and its clean Worktree needs no model, so this runs in the
// router call. Targets are task IDs or branch names; a branch named directly
// must be a plugin-created worker branch. The shared deletion helpers keep
// merges and deletions for one project serialized.
async function removeTargets(ctx, exec, targets, project) {
  const cwd = project ?? ctx.workingDirectory.get(exec.agent.session)
  let projectRoot
  try {
    projectRoot = await runCommand(ctx, ['rev-parse', '--show-toplevel'], cwd, exec.signal)
  } catch {
    throw new Error('Removing worker branches requires a git repository')
  }
  const head = await runCommand(ctx, ['rev-parse', '--abbrev-ref', 'HEAD'], projectRoot, exec.signal)
  const baseBranch = head === 'HEAD' ? undefined : head
  const [tasks, listing] = await Promise.all([
    listTasks(),
    runCommand(ctx, ['worktree', 'list', '--porcelain'], projectRoot, exec.signal),
  ])
  const worktrees = parseWorktrees(listing)
  const removedBranches = []
  const removedWorktrees = []
  for (const target of targets) {
    let task
    let branch = target
    if (TASK_ID.test(target)) {
      task = tasks.find(record => record.id === target)
      if (!task || task.projectRoot !== projectRoot) {
        throw new Error(`Remove target task ${target} does not belong to this project`)
      }
      if (RUNNING_STATUSES.has(task.status)) {
        throw new Error('The task is still running; stop its worker before deleting the branch')
      }
      branch = task.worktree?.branch
      if (typeof branch !== 'string' || !branch) {
        if (task.branchDeletedAt) continue
        throw new Error(`Remove target task ${target} has no worker branch`)
      }
    } else {
      task = taskOwningBranch(tasks, projectRoot, branch)
      if (task && RUNNING_STATUSES.has(task.status)) {
        throw new Error('The task is still running; stop its worker before deleting the branch')
      }
    }
    if (branch === baseBranch) throw new Error(`The base branch "${branch}" cannot be removed`)
    if (task) {
      const worktree = typeof task.worktree?.path === 'string' ? task.worktree.path : undefined
      const listed = worktrees.find(entry => entry.path === worktree && entry.branch === branch)
      const removed = await deleteWorkerBranch(ctx, task, exec.signal)
      if (removed.deleted) removedBranches.push(branch)
      if (listed) removedWorktrees.push(listed.path)
      continue
    }
    const worktree = worktrees.find(entry => entry.branch === branch)
    if (worktree) {
      if (!isPluginWorktree(projectRoot, worktree.path)) {
        throw new Error(`The worktree at ${worktree.path} was not created by this plugin; remove it manually`)
      }
      const removed = await deleteWorkerWorktreeAndBranch(ctx, {
        projectRoot, branch, path: worktree.path,
      }, exec.signal)
      if (removed.branchDeleted) removedBranches.push(branch)
      if (removed.worktreeDeleted) removedWorktrees.push(removed.path)
      continue
    }
    if (!PLUGIN_BRANCH.test(branch)) {
      throw new Error(`The branch "${branch}" is not a worker branch created by this plugin`)
    }
    const removed = await deleteWorkerBranchOnly(ctx, { projectRoot, branch }, exec.signal)
    if (removed.deleted) removedBranches.push(branch)
  }
  return { removedBranches, removedWorktrees }
}

export function removalSummary(value) {
  if (value.removedBranches.length === 0 && value.removedWorktrees.length === 0) {
    return 'No worker branch or worktree was left to remove.'
  }
  const parts = []
  if (value.removedBranches.length > 0) parts.push(`branch ${value.removedBranches.join(', ')}`)
  if (value.removedWorktrees.length > 0) parts.push(`worktree ${value.removedWorktrees.join(', ')}`)
  return `Removed ${parts.join(' and ')}.`
}

export function createRemoveTool(ctx) {
  return {
    name: 'remove_worker_branches',
    description: 'Delete worker branches and their worktrees immediately, without starting a worker or task. Pass the branch names or 16-character task IDs in branches.\n\nIt deletes only branches this plugin created and refuses the base branch, a running task, and a worktree with uncommitted changes; untracked files under ./tmp do not count as changes. project is optional and defaults to the Router directory. Use it only when the user explicitly asks to delete worker branches or worktrees.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        branches: {
          type: 'array',
          items: { type: 'string' },
          description: 'Required targets: branch names or 16-character task IDs, at most 20 targets.',
        },
        project: {
          type: 'string',
          description: 'Optional project root as an absolute path, exactly the value the project task panel uses to filter projects. Defaults to the Router directory.',
        },
      },
      required: ['branches'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          removedBranches: { type: 'array', items: { type: 'string' } },
          removedWorktrees: { type: 'array', items: { type: 'string' } },
        },
        required: ['removedBranches', 'removedWorktrees'],
      },
      render: (_args, value) => [{ type: 'text', text: removalSummary(value) }],
    },
    isConcurrencySafe: () => true,
    async execute(args = {}, exec) {
      if (!exec.agent) throw new Error('remove_worker_branches requires an Agent session')
      const { branches, project } = validateRemoveArguments(args)
      return removeTargets(ctx, exec, branches, project)
    },
  }
}
