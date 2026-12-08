import { listTasks, readTask, updateTask } from './task-store.js'
import { runCommand, runProcess } from './process.js'
import { deliveryStatusReason, isDeliverableStatus, isReviewedHead } from './delivery.js'
import { githubRepository, pullRequestUrl } from './github.js'

const REPOSITORY = /^([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+)$/
const PR_FIELDS = 'url,state,headRefOid,headRefName,baseRefName,isCrossRepository'

export function normalizePullRequestRepository(value) {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (!text) return undefined
  const direct = REPOSITORY.exec(text)
  if (direct) {
    const [, , name] = direct
    if (name !== '.' && name !== '..') return text
    return undefined
  }
  return githubRepository(text)
}

// The repository comes from the user's router input; a pull request is recorded
// as an intent only. The plugin pushes each recorded target branch separately
// and opens one pull request per branch after checking its approved review, so
// several targets are never combined into one branch for one pull request.
export function createPullRequestTool(ctx, agent, taskId) {
  return {
    name: 'request_pull_request',
    description: 'Record the pull request this merge task must open after review. Call it once with the repository named in the requirements.\n\nIt only records the repository: the plugin pushes each recorded target branch separately and opens one pull request per branch after checking that branch\'s approved review, because one pull request covers one branch. Never merge the target branches into one branch for a pull request.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        repository: {
          type: 'string',
          description: 'The target GitHub repository exactly as the requirements name it: owner/name or a GitHub URL.',
        },
      },
      required: ['repository'],
    },
    output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
    async execute({ repository }, exec) {
      const task = await readTask(taskId)
      if (exec.agent !== agent || task?.status !== 'running' || task.mode !== 'merge') {
        throw new Error('No active merge task')
      }
      const repo = normalizePullRequestRepository(repository)
      if (!repo) throw new Error('repository must be a GitHub owner/name or URL')
      if (Array.isArray(task.revertBranches) && task.revertBranches.length > 0) {
        throw new Error('This task records reverts; a revert is delivered by merging the reviewed branch, not by a pull request')
      }
      if (task.worktree?.path) {
        for (const branch of Array.isArray(task.mergeBranches) ? task.mergeBranches : []) {
          const contained = await runCommand(ctx, ['merge-base', '--is-ancestor', `refs/heads/${branch}`, 'HEAD'], task.worktree.path, exec.signal)
            .then(() => true, () => false)
          if (contained) {
            throw new Error('This task already merged target branches into its worktree; open pull requests in a separate merge task without merging them, because one pull request covers one branch')
          }
        }
      }
      const updated = await updateTask(taskId, latest => {
        if (latest.deliveryIntent === 'merge') {
          throw new Error('This merge task already recorded a merge; open pull requests in a separate merge task instead of merging the target branches into one branch')
        }
        if (latest.pullRequestRepository && latest.pullRequestRepository !== repo) {
          throw new Error(`This merge task already records pull requests for ${latest.pullRequestRepository}`)
        }
        return {
          deliveryIntent: 'pull-request',
          pullRequestRepository: repo,
          pullRequestRequestedAt: new Date().toISOString(),
        }
      })
      const targets = Array.isArray(updated.mergeBranches) ? updated.mergeBranches : []
      return `Recorded pull requests for ${targets.join(', ') || 'the recorded targets'} in ${repo}; the plugin opens one pull request per branch after review.`
    },
  }
}

async function pushUrlFor(ctx, projectRoot, repository, signal) {
  // The machine's existing git credentials are used by `git push`; when no
  // configured remote names the repository, fall back to its HTTPS URL.
  try {
    const output = await runCommand(ctx, ['remote', '-v'], projectRoot, signal)
    const urls = []
    for (const line of output.split('\n').filter(Boolean)) {
      const match = /^(\S+)\s+(\S+)\s+\((fetch|push)\)$/.exec(line)
      if (!match) continue
      if (githubRepository(match[2])?.toLowerCase() === repository.toLowerCase()) urls.push({ kind: match[3], url: match[2] })
    }
    const push = urls.find(entry => entry.kind === 'push') ?? urls.find(entry => entry.kind === 'fetch')
    if (push) return push.url
  } catch {
    // A project without remotes still works through gh's authenticated host.
  }
  return `https://github.com/${repository}.git`
}

async function targetBranches(task, records, git) {
  if (typeof task.baseBranch !== 'string' || !task.baseBranch) throw new Error('This task has no base branch')
  const branches = Array.isArray(task.mergeBranches) ? task.mergeBranches : []
  if (branches.length === 0) throw new Error('There are no target branches to pull request')
  const baseTip = await git(['rev-parse', '--verify', `refs/heads/${task.baseBranch}^{commit}`])
  const targets = []
  for (const branch of branches) {
    const head = await git(['rev-parse', '--verify', `refs/heads/${branch}^{commit}`])
    const owner = records.find(record => record.projectRoot === task.projectRoot &&
      record.worktree?.branch === branch &&
      isReviewedHead(record, head))
    if (!owner) {
      throw new Error(`The target branch ${branch} has no approved review; open a pull request only after its review passes`)
    }
    if (!isDeliverableStatus(owner.status, true)) throw new Error(deliveryStatusReason(owner.status))
    const merged = head === baseTip ||
      await git(['merge-base', '--is-ancestor', head, baseTip]).then(() => true, () => false)
    if (merged) throw new Error(`The target branch ${branch} is already merged into ${task.baseBranch}`)
    targets.push({ branch, head, title: owner.title || branch })
  }
  return targets
}

function exactPullRequest(view, target, baseBranch) {
  return view?.headRefOid === target.head &&
    view.headRefName === target.branch &&
    view.baseRefName === baseBranch &&
    view.isCrossRepository === false
}

async function viewPullRequest(gh, repository, branch) {
  try {
    return JSON.parse(await gh(['pr', 'view', branch, '--repo', `github.com/${repository}`, '--json', PR_FIELDS]))
  } catch {
    return undefined
  }
}

function recordEntry(latest, entry) {
  const pullRequests = [...(latest.pullRequests ?? []).filter(item => item?.branch !== entry.branch), entry]
  const merged = pullRequests.every(item => item.state === 'MERGED')
  return {
    pullRequests,
    prUrl: pullRequests[0]?.url,
    prState: merged ? 'MERGED' : 'OPEN',
  }
}

export async function publishPullRequests(ctx, task, signal, dependencies = {}) {
  if (task?.mode !== 'merge' || task.land !== true) throw new Error('Pull requests require an authorized merge task')
  const repository = normalizePullRequestRepository(task.pullRequestRepository)
  if (!repository) throw new Error('This merge task has no recorded pull request repository')
  const git = dependencies.git ?? (args => runCommand(ctx, args, task.projectRoot, signal))
  const gh = dependencies.gh ?? (args => runProcess(ctx, 'gh', args, task.projectRoot, signal))
  const update = dependencies.updateTask ?? updateTask
  const records = dependencies.records ?? await listTasks()
  const targets = await targetBranches(task, records, git)
  const pushUrl = await pushUrlFor(ctx, task.projectRoot, repository, signal)
  await gh(['auth', 'status', '--hostname', 'github.com'])
  const opened = []
  for (const target of targets) {
    signal?.throwIfAborted()
    let view = await viewPullRequest(gh, repository, target.branch)
    if (view) {
      if (view.state === 'CLOSED') throw new Error(`The pull request for ${target.branch} was closed; reopen it or dispatch a new task`)
      if (exactPullRequest(view, target, task.baseBranch)) {
        const entry = { branch: target.branch, head: target.head, url: pullRequestUrl(view.url), state: view.state }
        if (!entry.url) throw new Error('The existing pull request URL is not a GitHub pull request')
        await update(task.id, latest => recordEntry(latest, entry))
        opened.push(entry)
        continue
      }
    }
    // Push the immutable reviewed head: one branch, one pull request.
    await git(['push', '--recurse-submodules=no', '--', pushUrl, `${target.head}:refs/heads/${target.branch}`])
    view = await viewPullRequest(gh, repository, target.branch)
    if (view) {
      if (view.state === 'CLOSED') throw new Error(`The pull request for ${target.branch} was closed; reopen it or dispatch a new task`)
      if (!exactPullRequest(view, target, task.baseBranch)) {
        throw new Error(`The pull request for ${target.branch} does not match its reviewed branch and target`)
      }
      const entry = { branch: target.branch, head: target.head, url: pullRequestUrl(view.url), state: view.state }
      if (!entry.url) throw new Error('The existing pull request URL is not a GitHub pull request')
      await update(task.id, latest => recordEntry(latest, entry))
      opened.push(entry)
      continue
    }
    const created = await gh([
      'pr', 'create', '--repo', `github.com/${repository}`,
      '--head', target.branch, '--base', task.baseBranch,
      '--title', target.title,
      '--body', `Reviewed worker commit: ${target.head}\n\nSuperagent lite task: ${task.id}`,
    ])
    const url = pullRequestUrl(created.split(/\r?\n/).filter(Boolean).at(-1))
    if (!url || !url.toLowerCase().startsWith(`https://github.com/${repository.toLowerCase()}/pull/`)) {
      throw new Error('GitHub did not return a recognized pull request URL')
    }
    const entry = { branch: target.branch, head: target.head, url, state: 'OPEN' }
    await update(task.id, latest => recordEntry(latest, entry))
    opened.push(entry)
  }
  const merged = opened.every(entry => entry.state === 'MERGED')
  const next = await update(task.id, {
    status: merged ? 'merged' : 'awaiting-ci',
    prState: merged ? 'MERGED' : 'OPEN',
    failure: undefined,
  })
  return { pullRequests: opened, status: next.status }
}
