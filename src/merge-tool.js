import { readTask, updateTask } from './task-store.js'
import { runCommand } from './process.js'
import { mergedBranchCommit } from './merge.js'
import { isUntrackedScratchChange } from './tmp-write.js'

const BRANCH_NAME = /^[A-Za-z0-9._/-]{1,200}$/

function mergeTargets(task) {
  return Array.isArray(task?.mergeBranches) ? task.mergeBranches : []
}

function revertTargets(task) {
  return Array.isArray(task?.revertBranches) ? task.revertBranches : []
}

// Merging a delivered branch into the new merge worker's own worktree branch is
// ordinary work, not landing. The tool keeps that write inside the assigned
// worktree; the reviewed result reaches the base branch only through the code
// that runs after review.
export function createMergeTool(ctx, agent, taskId) {
  return {
    name: 'merge_branch',
    description: 'Merge one branch from this merge task\'s target list into the assigned worktree branch. Call it once per target after create_worktree and before request_merge and review_worker_commit; resolve and commit any conflict it reports.\n\nThis is local consolidation work, never landing: it does not push, open a pull request, or change the base branch.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        branch: { type: 'string', description: 'One branch from the task\'s recorded merge targets.' },
      },
      required: ['branch'],
    },
    output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
    async execute({ branch }, exec) {
      const task = await readTask(taskId)
      if (exec.agent !== agent || task?.status !== 'running' || task.mode !== 'merge' || !task.worktree) {
        throw new Error('No active merge worktree')
      }
      if (task.deliveryIntent === 'pull-request') {
        throw new Error('This task records a pull request; do not merge the target branches into one branch. Record the pull request instead, or use a separate merge task.')
      }
      const target = typeof branch === 'string' ? branch.trim() : ''
      if (!BRANCH_NAME.test(target) || !mergeTargets(task).includes(target)) {
        throw new Error('Merge only a branch recorded in this task\'s merge targets')
      }
      const { path, branch: current } = task.worktree
      const checkedOut = await runCommand(ctx, ['symbolic-ref', '--quiet', '--short', 'HEAD'], path, exec.signal)
        .catch(() => undefined)
      if (checkedOut !== current) {
        throw new Error('Worker is no longer on its assigned worktree branch')
      }
      const dirty = await runCommand(ctx, ['status', '--porcelain', '--untracked-files=all'], path, exec.signal)
      if (dirty.split('\n').some(line => line && !isUntrackedScratchChange(line))) {
        throw new Error('Commit or remove uncommitted changes before merging another branch')
      }
      if (await runCommand(ctx, ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], path, exec.signal).catch(() => undefined)) {
        throw new Error('A merge is already in progress; resolve and commit it before merging another branch')
      }
      try {
        await runCommand(ctx, ['rev-parse', '--verify', `refs/heads/${target}^{commit}`], path, exec.signal)
      } catch {
        throw new Error(`The merge target branch "${target}" was not found`)
      }
      const contained = await runCommand(ctx, ['merge-base', '--is-ancestor', `refs/heads/${target}`, 'HEAD'], path, exec.signal)
        .then(() => true, () => false)
      if (contained) return `${target} is already contained in ${current}; nothing to merge.`
      try {
        await runCommand(ctx, ['-c', 'commit.gpgsign=false', 'merge', '--no-ff', '--log', '--no-edit', target], path, exec.signal)
      } catch (error) {
        const conflicts = (await runCommand(ctx, ['diff', '--name-only', '--diff-filter=U'], path, exec.signal).catch(() => ''))
          .split('\n').filter(Boolean)
        if (conflicts.length === 0) throw error
        throw new Error(`Merge conflict in ${conflicts.join(', ')}; resolve the conflicts, stage and commit them, run the tests, then continue with the remaining targets`)
      }
      const head = await runCommand(ctx, ['rev-parse', '--verify', 'HEAD^{commit}'], path, exec.signal)
      return `Merged ${target} into ${current} at ${head}.`
    },
  }
}

// The final merge is a delivery intent, not worker work: the tool takes no
// branch because a merge always lands the current branch into the base branch,
// and the plugin performs it only after the review passes.
export function createMergeIntentTool(ctx, agent, taskId) {
  return {
    name: 'request_merge',
    description: 'Record that the plugin must merge this merge task\'s reviewed branch into the base branch after review. Call it once after merge_branch has merged every merge target and revert_branch has reverted every revert target, and before review_worker_commit.\n\nIt takes no branch: the delivery always lands the current branch, and the tool only records the intent; it never merges, pushes, or opens a pull request.',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
    async execute(_args, exec) {
      const task = await readTask(taskId)
      if (exec.agent !== agent || task?.status !== 'running' || task.mode !== 'merge' || !task.worktree) {
        throw new Error('No active merge worktree')
      }
      if (task.deliveryIntent === 'pull-request') {
        throw new Error('This task records a pull request; do not merge the target branches into one branch for it')
      }
      for (const branch of mergeTargets(task)) {
        const contained = await runCommand(ctx, ['merge-base', '--is-ancestor', `refs/heads/${branch}`, 'HEAD'], task.worktree.path, exec.signal)
          .then(() => true, () => false)
        if (!contained) throw new Error(`Merge the recorded target ${branch} with merge_branch before recording the merge`)
      }
      const updated = await updateTask(taskId, latest => {
        if (latest.deliveryIntent === 'pull-request') {
          throw new Error('This task records a pull request; do not merge the target branches into one branch for it')
        }
        return { deliveryIntent: 'merge', mergeRequestedAt: new Date().toISOString() }
      })
      return `Recorded the merge of ${updated.worktree?.branch} into ${updated.baseBranch}; the plugin performs it after review.`
    },
  }
}

// Undoing a merge is ordinary work in the merge worker's own worktree, not
// landing: the tool reverts the recorded branch's merge commit on the assigned
// branch, so the reviewed revert commit reaches the base branch only through
// request_merge and the code that runs after review. A conflict is left in the
// worktree for the worker to resolve.
export function createRevertTool(ctx, agent, taskId) {
  return {
    name: 'revert_branch',
    description: 'Revert one branch recorded as a revert target of this merge task. Call it once per target after create_worktree and before request_merge and review_worker_commit; it undoes that branch\'s merge commit on the assigned worktree branch. Resolve and commit any conflict it reports.\n\nThis is local work, never landing: it does not push, open a pull request, or change the base branch.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        branch: { type: 'string', description: 'One branch from the task\'s recorded revert targets.' },
      },
      required: ['branch'],
    },
    output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
    async execute({ branch }, exec) {
      const task = await readTask(taskId)
      if (exec.agent !== agent || task?.status !== 'running' || task.mode !== 'merge' || !task.worktree) {
        throw new Error('No active merge worktree')
      }
      if (task.deliveryIntent === 'pull-request') {
        throw new Error('This task records a pull request; a revert is delivered by merging the reviewed branch, so do not revert a branch for this task')
      }
      const target = typeof branch === 'string' ? branch.trim() : ''
      if (!BRANCH_NAME.test(target) || !revertTargets(task).includes(target)) {
        throw new Error('Revert only a branch recorded in this task\'s revert targets')
      }
      const { path, branch: current } = task.worktree
      const checkedOut = await runCommand(ctx, ['symbolic-ref', '--quiet', '--short', 'HEAD'], path, exec.signal)
        .catch(() => undefined)
      if (checkedOut !== current) {
        throw new Error('Worker is no longer on its assigned worktree branch')
      }
      const dirty = await runCommand(ctx, ['status', '--porcelain', '--untracked-files=all'], path, exec.signal)
      if (dirty.split('\n').some(line => line && !isUntrackedScratchChange(line))) {
        throw new Error('Commit or remove uncommitted changes before reverting another branch')
      }
      for (const [state, label] of [['MERGE_HEAD', 'merge'], ['REVERT_HEAD', 'revert'], ['CHERRY_PICK_HEAD', 'cherry-pick']]) {
        const active = await runCommand(ctx, ['rev-parse', '--verify', '--quiet', state], path, exec.signal).catch(() => undefined)
        if (active) throw new Error(`A ${label} is in progress; resolve and commit it before reverting another branch`)
      }
      const mergeCommit = await mergedBranchCommit(ctx, 'HEAD', target, path, exec.signal)
      if (!mergeCommit) {
        throw new Error(`The branch "${target}" has no merge commit in this branch; only a branch merged with a merge commit can be reverted`)
      }
      const subject = await runCommand(ctx, ['log', '-1', '--format=%s', mergeCommit], path, exec.signal)
      const reverted = await runCommand(ctx, ['log', '--format=%s', '--fixed-strings', `--grep=Revert "${subject}"`, 'HEAD'], path, exec.signal)
      if (reverted.split('\n').includes(`Revert "${subject}"`)) {
        return `${target} is already reverted on ${current}; nothing to revert.`
      }
      try {
        await runCommand(ctx, ['-c', 'commit.gpgsign=false', 'revert', '--no-edit', '-m', '1', mergeCommit], path, exec.signal)
      } catch (error) {
        const conflicts = (await runCommand(ctx, ['diff', '--name-only', '--diff-filter=U'], path, exec.signal).catch(() => ''))
          .split('\n').filter(Boolean)
        if (conflicts.length === 0) throw error
        throw new Error(`Revert conflict in ${conflicts.join(', ')}; resolve the conflicts, stage the files, run git -c core.editor=true revert --continue, run the tests, then continue with the remaining targets`)
      }
      const head = await runCommand(ctx, ['rev-parse', '--verify', 'HEAD^{commit}'], path, exec.signal)
      return `Reverted the merge of ${target} at ${head}.`
    },
  }
}
