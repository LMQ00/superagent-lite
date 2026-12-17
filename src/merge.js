import { updateTask } from './task-store.js'
import { runCommand } from './process.js'
import { assertStillDeliverable, deliverableHead } from './delivery.js'
import { worktreeHead } from './review.js'
import { isUntrackedScratchChange } from './tmp-write.js'

function dirtyTargetLine(line) {
  return line && line !== '?? .agents/worktrees/.gitignore' && !isUntrackedScratchChange(line)
}

// One `git status --porcelain=v2 --branch` read replaces the separate
// rev-parse, status and symbolic-ref calls the panel used to spawn per
// Worktree. The porcelain status output also carries the current branch and
// HEAD, which is everything the panel needs to derive its Git facts.
export function parseStatusV2(output) {
  let head
  let branch
  let dirty = false
  let scratchFiles = false
  for (const line of output.split('\n')) {
    if (line.startsWith('# ')) {
      if (line.startsWith('# branch.oid ')) {
        const value = line.slice('# branch.oid '.length).trim()
        if (/^[0-9a-f]{40,64}$/i.test(value)) head = value
      } else if (line.startsWith('# branch.head ')) {
        const value = line.slice('# branch.head '.length).trim()
        if (value && value !== '(detached)') branch = value
      }
    } else if (line && line !== '? .agents/worktrees/.gitignore') {
      if (isUntrackedScratchChange(line)) scratchFiles = true
      else dirty = true
    }
  }
  return { head, branch, dirty, scratchFiles }
}

// Untracked scratch under ./tmp or artifacts under ./out do not make a
// worktree dirty, but git still refuses to remove a worktree that contains
// untracked files.
async function clearScratchFiles(ctx, path, signal) {
  await runCommand(ctx, ['clean', '-fd', '--', 'tmp', 'out'], path, signal).catch(error => {
    throw new Error(`Could not clear untracked scratch or artifact files under ./tmp or ./out in the worktree at ${path}: ${error.message}`)
  })
}

async function removeWorktree(ctx, git, path, facts, signal) {
  if (facts.scratchFiles) await clearScratchFiles(ctx, path, signal)
  await git(['worktree', 'remove', path]).catch(error => {
    throw new Error(`Could not remove the worker worktree at ${path}: ${error.message}`)
  })
}

function cleanMergeError(error) {
  if (error?.exitCode === 1) return new Error('Merge would conflict; the target was not changed')
  return error
}

// A merge switches the shared project checkout, so merges and branch deletions
// for one Project root run one at a time. Both the panel's merge and
// delete-branch actions go through this queue.
const queues = new Map()
const RUNNING = new Set(['queued', 'starting', 'running', 'resuming', 'publishing', 'merging'])

function serializeByRoot(root, operation) {
  const previous = queues.get(root) ?? Promise.resolve()
  const current = previous.catch(() => {}).then(operation)
  queues.set(root, current)
  return current.finally(() => {
    if (queues.get(root) === current) queues.delete(root)
  })
}

// Merge the reviewed worker head into a local branch. No GitHub account, push
// or Pull request is involved: this is a plain local merge into a chosen branch.
export async function mergeWorkerBranch(ctx, task, target, signal, update = updateTask) {
  if (task.status === 'merged') {
    return { head: task.review?.head, target, baseHead: undefined, alreadyMerged: true }
  }
  const head = await deliverableHead(task, () => worktreeHead(ctx, task, signal))
  if (typeof target !== 'string' || !/^[A-Za-z0-9._\/-]{1,200}$/.test(target)) throw new Error('A merge target branch is required')
  const branch = task.worktree.branch
  if (target === branch) throw new Error('The merge target cannot be the worker branch')
  const root = task.projectRoot
  return serializeByRoot(root, async () => {
    const git = args => runCommand(ctx, args, root, signal)
    try {
      await git(['rev-parse', '--verify', `refs/heads/${target}^{commit}`])
    } catch {
      throw new Error(`The merge target branch "${target}" was not found`)
    }
    const previous = await git(['symbolic-ref', '--quiet', '--short', 'HEAD'])
    const dirty = await git(['status', '--porcelain', '--untracked-files=all'])
    if (dirty.split('\n').some(dirtyTargetLine)) throw new Error('The project checkout has uncommitted changes')
    try {
      await git(['merge-tree', '--write-tree', `refs/heads/${target}`, head])
    } catch (error) {
      throw cleanMergeError(error)
    }
    if (previous !== target) await git(['switch', '--quiet', target])
    let failure
    let result
    let restoreProblem
    try {
      if (await git(['symbolic-ref', '--quiet', '--short', 'HEAD']) !== target) {
        throw new Error('The project checkout moved to another branch during merge preparation')
      }
      const dirtyNow = await git(['status', '--porcelain', '--untracked-files=all'])
      if (dirtyNow.split('\n').some(dirtyTargetLine)) throw new Error('The project checkout has uncommitted changes')
      await update(task.id, latest => {
        if (latest.status === 'merged') throw new Error('This branch is already merged')
        assertStillDeliverable(latest, head)
        return { status: 'merging' }
      })
      try {
        // --log appends the merged branch's one-line commit descriptions to the
        // merge commit, so the base branch history keeps the functional commits
        // and their messages instead of only a bare merge line.
        const mergeArgs = [
          '-c', 'commit.gpgsign=false', 'merge', '--no-ff', '--log', '--no-overwrite-ignore',
          '-m', `Merge branch '${branch}'`,
        ]
        if (typeof task.title === 'string' && task.title.trim()) mergeArgs.push('-m', task.title.trim())
        mergeArgs.push(head)
        await git(mergeArgs)
      } catch (error) {
        await update(task.id, { status: 'delivery-blocked', failure: `Merge did not report success: ${error.message}` })
        throw new Error(`Merge did not report success; inspect the target before retrying: ${error.message}`)
      }
      const baseHead = await git(['rev-parse', '--verify', 'HEAD^{commit}'])
      await update(task.id, { status: 'merged', mergeTarget: target, failure: undefined })
      result = { head, target, baseHead, alreadyMerged: false }
    } catch (error) {
      failure = error
    } finally {
      if (previous !== target) {
        try {
          await git(['switch', '--quiet', previous])
        } catch (error) {
          restoreProblem = error
        }
      }
    }
    if (failure) {
      const suffix = restoreProblem
        ? ` The project checkout is still on ${target}; restore ${previous} manually: ${restoreProblem.message}`
        : ''
      failure.message = `${failure.message}${suffix}`
      throw failure
    }
    return restoreProblem
      ? { ...result, checkoutRestored: false, restoreError: restoreProblem.message }
      : result
  })
}

export function parseWorktrees(output) {
  return output.split('\n\n').map(block => {
    const lines = block.split('\n')
    const path = lines.find(line => line.startsWith('worktree '))?.slice('worktree '.length)
    const ref = lines.find(line => line.startsWith('branch '))?.slice('branch '.length)
    return path ? { path, branch: ref?.replace(/^refs\/heads\//, '') } : undefined
  }).filter(Boolean)
}

// Delete the worker branch and its clean Worktree. The branch may be merged or
// unmerged; a running Task, an uncommitted Worktree and a branch checked out by
// another Worktree are refused. Branch deletion itself is left to `git branch
// -D`, which refuses a branch another Worktree still holds; only that failure
// path re-reads the listing to name the holder.
export async function deleteWorkerBranch(ctx, task, signal, update = updateTask) {
  if (RUNNING.has(task.status)) throw new Error('The task is still running; stop its worker before deleting the branch')
  const { path, branch } = task.worktree ?? {}
  if (typeof branch !== 'string' || !branch) {
    if (task.worktree === undefined && task.branchDeletedAt) return { branch: undefined, deleted: false }
    throw new Error('This task has no worker branch')
  }
  const root = task.projectRoot
  return serializeByRoot(root, async () => {
    const git = args => runCommand(ctx, args, root, signal)
    const listed = parseWorktrees(await git(['worktree', 'list', '--porcelain']))
    const own = typeof path === 'string' && path ? listed.find(entry => entry.path === path) : undefined
    if (own && own.branch !== branch) {
      throw new Error(`The worktree at ${path} is not on the worker branch ${branch}; remove it before deleting the branch`)
    }
    const elsewhere = listed.find(entry => entry.branch === branch && entry.path !== path)
    if (elsewhere) {
      throw new Error(`The worker branch is still checked out in the worktree at ${elsewhere.path}; remove it before deleting the branch`)
    }
    if (own) {
      const facts = await runCommand(ctx, ['status', '--porcelain=v2', '--branch', '--untracked-files=all'], own.path, signal)
        .then(parseStatusV2, () => undefined)
      if (facts?.dirty) {
        throw new Error('The worker worktree has uncommitted changes; commit or remove them before deleting the branch')
      }
      await removeWorktree(ctx, git, own.path, facts ?? {}, signal)
    }
    let deleted = true
    try {
      await git(['branch', '-D', branch])
    } catch (error) {
      const exists = await git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`]).then(() => true, () => false)
      if (exists) {
        const holder = parseWorktrees(await git(['worktree', 'list', '--porcelain']).catch(() => ''))
          .find(entry => entry.branch === branch)
        if (holder) {
          throw new Error(`The worker branch is still checked out in the worktree at ${holder.path}; remove it before deleting the branch`)
        }
        throw new Error(`Could not delete the worker branch ${branch}: ${error.message}`)
      }
      deleted = false
    }
    await update(task.id, { worktree: undefined, branchDeletedAt: new Date().toISOString() })
    return { branch, deleted }
  })
}

// The branch/worktree tab deletes the two plugin-created objects separately:
// removing a worktree keeps its branch, and deleting the branch only happens
// after no worktree (including the project checkout) still holds it.
export async function removeWorkerWorktree(ctx, { projectRoot, branch, path, task }, signal) {
  if (RUNNING.has(task?.status)) throw new Error('The task is still running; stop its worker before deleting the worktree')
  return serializeByRoot(projectRoot, async () => {
    const git = args => runCommand(ctx, args, projectRoot, signal)
    const facts = await runCommand(ctx, ['status', '--porcelain=v2', '--branch', '--untracked-files=all'], path, signal)
      .then(parseStatusV2, () => undefined)
    if (!facts) throw new Error(`The worktree at ${path} no longer exists`)
    if (facts.branch !== branch) throw new Error(`The worktree at ${path} is not on the worker branch ${branch}`)
    if (facts.dirty) {
      throw new Error('The worker worktree has uncommitted changes; commit or remove them before deleting the worktree')
    }
    await removeWorktree(ctx, git, path, facts, signal)
    return { branch, path, deleted: true }
  })
}

// The branch/worktree tab also offers one step for a Worktree and its branch:
// the clean Worktree is removed first inside the same per-root queue, then the
// branch is deleted once no Worktree holds it. Orphan plugin objects have no
// Task record, so `task` is optional. If the branch delete fails after the
// Worktree is gone, the error names the leftover branch instead of reporting
// success.
export async function deleteWorkerWorktreeAndBranch(ctx, { projectRoot, branch, path, task }, signal, update = updateTask) {
  if (RUNNING.has(task?.status)) throw new Error('The task is still running; stop its worker before deleting the worktree and branch')
  return serializeByRoot(projectRoot, async () => {
    const git = args => runCommand(ctx, args, projectRoot, signal)
    const facts = await runCommand(ctx, ['status', '--porcelain=v2', '--branch', '--untracked-files=all'], path, signal)
      .then(parseStatusV2, () => undefined)
    if (!facts) throw new Error(`The worktree at ${path} no longer exists`)
    if (facts.branch !== branch) throw new Error(`The worktree at ${path} is not on the worker branch ${branch}`)
    if (facts.dirty) {
      throw new Error('The worker worktree has uncommitted changes; commit or remove them before deleting the branch')
    }
    await removeWorktree(ctx, git, path, facts, signal)
    let branchDeleted = true
    try {
      await git(['branch', '-D', branch])
    } catch (error) {
      const exists = await git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`]).then(() => true, () => false)
      if (exists) {
        const holder = parseWorktrees(await git(['worktree', 'list', '--porcelain']).catch(() => ''))
          .find(entry => entry.branch === branch && entry.path !== path)
        if (holder) {
          throw new Error(`The worktree at ${path} was removed, but the worker branch ${branch} is still checked out in the worktree at ${holder.path}; remove it before deleting the branch`)
        }
        throw new Error(`The worktree at ${path} was removed, but the worker branch ${branch} could not be deleted and still exists: ${error.message}`)
      }
      branchDeleted = false
    }
    if (task) await update(task.id, { worktree: undefined, branchDeletedAt: new Date().toISOString() })
    return { branch, path, worktreeDeleted: true, branchDeleted }
  })
}

export async function deleteWorkerBranchOnly(ctx, { projectRoot, branch, task }, signal, update = updateTask) {
  if (RUNNING.has(task?.status)) throw new Error('The task is still running; stop its worker before deleting the branch')
  return serializeByRoot(projectRoot, async () => {
    const git = args => runCommand(ctx, args, projectRoot, signal)
    try {
      await git(['branch', '-D', branch])
    } catch (error) {
      const exists = await git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`]).then(() => true, () => false)
      if (!exists) return { branch, deleted: false }
      const holder = parseWorktrees(await git(['worktree', 'list', '--porcelain']).catch(() => ''))
        .find(entry => entry.branch === branch)
      if (holder) throw new Error(`Delete the worktree at ${holder.path} before deleting its branch`)
      throw new Error(`Could not delete the worker branch ${branch}: ${error.message}`)
    }
    if (task) await update(task.id, { worktree: undefined, branchDeletedAt: new Date().toISOString() })
    return { branch, deleted: true }
  })
}

// Read-only ancestor check shared by the dispatch and status inventories: a
// worker tip already contained in the base tip needs no merge.
export async function tipMergedInto(ctx, projectRoot, tip, baseTip, signal) {
  if (!tip || !baseTip) return false
  if (tip === baseTip) return true
  return runCommand(ctx, ['merge-base', '--is-ancestor', tip, baseTip], projectRoot, signal)
    .then(() => true, () => false)
}

// The merge commit that brought `branch` into `revision`. Both a direct
// delivery and a merge worker's consolidated branch can bring the branch in:
// a combined delivery merge's second parent holds several branches, so
// reverting that commit would undo the whole delivery. Walk the merge commits
// on the ancestry path from the branch tip to the revision and prefer the
// merge that introduced the branch into another line (its second parent is in
// the branch's history and its first parent is not); only when no such inner
// merge exists fall back to the delivery merge whose second parent is the
// branch tip. A branch merged by fast-forward has no merge commit.
export async function mergedBranchCommit(ctx, revision, branch, cwd, signal) {
  if (typeof branch !== 'string' || !branch) return undefined
  const tip = await runCommand(ctx, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`], cwd, signal)
    .catch(() => undefined)
  if (!tip) return undefined
  const reachable = new Set(
    (await runCommand(ctx, ['rev-list', tip], cwd, signal)).split('\n').filter(Boolean),
  )
  const listing = await runCommand(ctx, ['rev-list', '--merges', '--parents', '--ancestry-path', `${tip}..${revision}`], cwd, signal)
  let delivery
  for (const line of listing.split('\n')) {
    if (!line) continue
    const [commit, first, second, ...rest] = line.split(' ')
    if (!commit || !first || !second || rest.length > 0) continue
    const fromBranch = reachable.has(second)
    if (!fromBranch) continue
    if (!reachable.has(first)) return commit
    delivery ??= commit
  }
  return delivery
}
