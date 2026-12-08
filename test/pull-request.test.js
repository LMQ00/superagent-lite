import assert from 'node:assert/strict'
import test from 'node:test'

const { publishPullRequests } = await import('../src/pull-request.js')

const baseTip = 'a'.repeat(40)
const firstHead = 'b'.repeat(40)
const secondHead = 'c'.repeat(40)

function target(id, branch, head, title = 'Delivered work') {
  return {
    id,
    title,
    projectRoot: '/repo',
    status: 'awaiting-merge',
    worktree: { branch },
    review: { approved: true, head },
  }
}

function task(extra = {}) {
  return {
    id: '6000000000000010',
    mode: 'merge',
    land: true,
    projectRoot: '/repo',
    baseBranch: 'main',
    deliveryIntent: 'pull-request',
    pullRequestRepository: 'owner/repo',
    mergeBranches: ['sl-first', 'sl-second'],
    ...extra,
  }
}

function fixture({ records, existing } = {}) {
  const heads = new Map([['main', baseTip], ['sl-first', firstHead], ['sl-second', secondHead]])
  const pushes = []
  const created = []
  const views = []
  const updates = []
  let state = task()
  const git = async args => {
    if (args[0] === 'rev-parse') {
      const ref = args.at(-1).replace(/^refs\/heads\//, '').replace(/\^\{commit\}$/, '')
      if (!heads.has(ref)) throw new Error(`missing ${ref}`)
      return heads.get(ref)
    }
    if (args[0] === 'merge-base' && args[1] === '--is-ancestor') {
      if (args[2] === baseTip) return ''
      throw new Error('not an ancestor')
    }
    if (args[0] === 'push') {
      pushes.push(args)
      return ''
    }
    throw new Error(`unexpected git ${args.join(' ')}`)
  }
  let pulls = 0
  const gh = async args => {
    views.push(args)
    if (args[0] === 'auth') return ''
    if (args[1] === 'view') {
      const found = existing?.(args[2])
      if (found) return JSON.stringify(found)
      throw new Error('no pull request')
    }
    if (args[1] === 'create') {
      created.push(args)
      pulls += 1
      return `https://github.com/owner/repo/pull/${pulls}`
    }
    throw new Error(`unexpected gh ${args.join(' ')}`)
  }
  const ctx = {
    subprocess: {
      async resolveExecutable(name) { return name },
      spawn({ argv }) {
        const command = argv[0] === 'git' ? 'git' : argv[0]
        let output = ''
        let exitCode = 0
        if (command === 'git' && argv.includes('remote')) {
          output = 'origin\tgit@github.com:owner/repo.git (fetch)\norigin\tgit@github.com:owner/repo.git (push)\n'
        } else if (command === 'git') {
          exitCode = 1
        }
        return {
          done: Promise.resolve({ exitCode }),
          collected: {
            stdout: { readFrom: () => ({ text: output, lossy: false }) },
            stderr: { readFrom: () => ({ text: '', lossy: false }) },
          },
        }
      },
    },
  }
  const record = (id, changes) => {
    updates.push(changes)
    state = { ...state, ...(typeof changes === 'function' ? changes(state) : changes) }
    return state
  }
  return {
    ctx,
    git,
    gh,
    pushes,
    created,
    views,
    updates,
    records: records ?? [],
    record,
    get state() { return state },
  }
}

test('pull requests are opened one per target branch, never from a combined branch', async () => {
  const run = fixture({
    records: [target('1000000000000001', 'sl-first', firstHead), target('1000000000000002', 'sl-second', secondHead)],
  })
  const result = await publishPullRequests(run.ctx, task(), undefined, {
    git: run.git, gh: run.gh, records: run.records, updateTask: run.record,
  })
  assert.equal(result.status, 'awaiting-ci')
  assert.equal(run.pushes.length, 2)
  assert.ok(run.pushes.some(args => args.includes(`${firstHead}:refs/heads/sl-first`)))
  assert.ok(run.pushes.some(args => args.includes(`${secondHead}:refs/heads/sl-second`)))
  assert.ok(!run.pushes.some(args => args.includes('sl-merged')))
  assert.equal(run.created.length, 2)
  assert.ok(run.created.some(args => args.includes('--head') && args[args.indexOf('--head') + 1] === 'sl-first'))
  assert.ok(run.created.some(args => args.includes('--head') && args[args.indexOf('--head') + 1] === 'sl-second'))
  assert.deepEqual(run.state.pullRequests.map(entry => entry.branch), ['sl-first', 'sl-second'])
  assert.equal(run.state.prUrl, 'https://github.com/owner/repo/pull/1')
})

test('a target branch without an approved review is refused', async () => {
  const run = fixture({ records: [target('1000000000000001', 'sl-first', firstHead)] })
  await assert.rejects(
    publishPullRequests(run.ctx, task(), undefined, { git: run.git, gh: run.gh, records: run.records, updateTask: run.record }),
    /sl-second has no approved review/,
  )
  assert.equal(run.created.length, 0)
})

test('a target branch outside the delivery statuses is refused even with its approved head', async () => {
  for (const status of ['cancelled', 'running', 'completed']) {
    const run = fixture({
      records: [
        target('1000000000000001', 'sl-first', firstHead, 'Delivered work'),
        target('1000000000000002', 'sl-second', secondHead, 'Delivered work'),
      ],
    })
    run.records[0] = { ...run.records[0], status }
    await assert.rejects(
      publishPullRequests(run.ctx, task(), undefined, { git: run.git, gh: run.gh, records: run.records, updateTask: run.record }),
      new RegExp(`The task is ${status}`),
    )
    assert.equal(run.created.length, 0)
  }
})

test('a target branch already merged into the base branch is refused', async () => {
  const run = fixture({
    records: [target('1000000000000001', 'sl-first', firstHead), target('1000000000000002', 'sl-second', secondHead)],
  })
  const original = run.git
  const git = async args => {
    if (args[0] === 'merge-base' && args[1] === '--is-ancestor' && args[2] === secondHead) return ''
    return original(args)
  }
  await assert.rejects(
    publishPullRequests(run.ctx, task(), undefined, { git, gh: run.gh, records: run.records, updateTask: run.record }),
    /already merged/,
  )
})

test('an existing exact pull request is reused instead of creating a duplicate', async () => {
  const run = fixture({
    records: [target('1000000000000001', 'sl-first', firstHead), target('1000000000000002', 'sl-second', secondHead)],
    existing: branch => branch === 'sl-first'
      ? {
        url: 'https://github.com/owner/repo/pull/9', state: 'OPEN', headRefOid: firstHead,
        headRefName: 'sl-first', baseRefName: 'main', isCrossRepository: false,
      }
      : undefined,
  })
  const result = await publishPullRequests(run.ctx, task(), undefined, {
    git: run.git, gh: run.gh, records: run.records, updateTask: run.record,
  })
  assert.equal(result.status, 'awaiting-ci')
  assert.equal(run.created.length, 1)
  assert.equal(run.state.pullRequests.find(entry => entry.branch === 'sl-first').url, 'https://github.com/owner/repo/pull/9')
})

test('a closed pull request blocks the delivery', async () => {
  const run = fixture({
    records: [target('1000000000000001', 'sl-first', firstHead), target('1000000000000002', 'sl-second', secondHead)],
    existing: branch => branch === 'sl-first'
      ? {
        url: 'https://github.com/owner/repo/pull/9', state: 'CLOSED', headRefOid: firstHead,
        headRefName: 'sl-first', baseRefName: 'main', isCrossRepository: false,
      }
      : undefined,
  })
  await assert.rejects(
    publishPullRequests(run.ctx, task(), undefined, { git: run.git, gh: run.gh, records: run.records, updateTask: run.record }),
    /was closed/,
  )
})
