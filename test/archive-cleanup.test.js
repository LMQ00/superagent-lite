import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { fileURLToPath } from 'node:url'

const tmp = fileURLToPath(new URL('../tmp/', import.meta.url))
await mkdir(tmp, { recursive: true })
const home = await mkdtemp(join(tmp, 'archive-cleanup-'))
const originalHome = process.env.HOME
process.env.HOME = home

after(async () => {
  if (originalHome === undefined) delete process.env.HOME
  else process.env.HOME = originalHome
  await rm(home, { recursive: true, force: true })
})

const { createMemoryStore } = await import('../src/memory-store.js')
const {
  ARCHIVE_LIMIT_TIERS, DEFAULT_ARCHIVE_LIMIT_BYTES, defaultWorkerSettings,
  readWorkerSettings, saveWorkerSettings,
} = await import('../src/worker-settings.js')
const { createSettingsPanelHandler } = await import('../src/settings-panel.js')
const {
  cleanArchives, completionProjectedTasks, enforceArchiveQuota, enforceArchiveLimit, protectedSessionIds,
} = await import('../src/archive-cleanup.js')
const { createTask, listTasks, removeTask } = await import('../src/task-store.js')

const archiveRoot = join(home, '.dsh', 'superagent-lite', 'task', 'archive')
const store = createMemoryStore()

let taskSequence = 0
async function makeTask(status, workerSessionId) {
  const id = (++taskSequence).toString(16).padStart(16, '0')
  await createTask({
    id,
    title: `Task ${id}`,
    projectRoot: join(home, 'project'),
    task: 'Exercise archive cleanup.',
    mode: 'change',
    parentSessionId: 'router',
    workerSessionId,
    status,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  })
  return id
}

let archiveSequence = 0
async function writeTurn(sessionId, { size = 0, mtime } = {}) {
  const source = { sessionId, seq: ++archiveSequence }
  await store.archive.write(source, { turn: 1, body: 'x'.repeat(size) })
  const path = join(archiveRoot,
    `${createHash('sha256').update(`${sessionId}\0${source.seq}`).digest('hex')}.json`)
  if (mtime) await utimes(path, mtime, mtime)
  return path
}

function ownerHandler() {
  return createSettingsPanelHandler({ admit: () => ({ peer: { principal: { kind: 'owner' } } }) })
}

async function request(handler, method, body, headers = { 'content-type': 'application/json' }) {
  const result = {}
  const req = {
    method, headers,
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) yield Buffer.from(JSON.stringify(body))
    },
  }
  const res = {
    writeHead(status, values) { Object.assign(result, { status, headers: values }); return this },
    end(value) { result.body = value },
  }
  await handler(req, res)
  return result
}

beforeEach(async () => {
  await store.archive.clean({ keepSessionIds: [] })
  await saveWorkerSettings(defaultWorkerSettings())
  for (const task of await listTasks()) await removeTask(task.id)
})

test('the settings endpoint reports archive tiers and usage, and rejects invalid tiers', async () => {
  const handler = ownerHandler()
  await writeTurn('session-usage', { size: 1024 })
  const initial = await request(handler, 'GET')
  assert.equal(initial.status, 200)
  const loaded = JSON.parse(initial.body)
  assert.equal(loaded.settings.archiveLimitBytes, DEFAULT_ARCHIVE_LIMIT_BYTES)
  assert.deepEqual(loaded.limits.archiveLimitBytes.tiers, ARCHIVE_LIMIT_TIERS)
  assert.equal(loaded.archive.usage.entries, 1)
  assert.ok(loaded.archive.usage.bytes > 1024)

  const invalid = await request(handler, 'POST', { archiveLimitBytes: 12 })
  assert.equal(invalid.status, 400)
  assert.match(JSON.parse(invalid.body).error, /archiveLimitBytes/)
  assert.equal((await readWorkerSettings()).archiveLimitBytes, DEFAULT_ARCHIVE_LIMIT_BYTES)

  const unlimited = await request(handler, 'POST', {
    workerModel: null, maxWorkers: 3, archiveLimitBytes: null,
  })
  assert.equal(unlimited.status, 200)
  assert.equal(JSON.parse(unlimited.body).settings.archiveLimitBytes, null)
  assert.equal((await readWorkerSettings()).archiveLimitBytes, null)

  const unknownAction = await request(handler, 'POST', { action: 'clean', maxWorkers: 2 })
  assert.equal(unknownAction.status, 400)
})

test('the settings endpoint only allows the installation owner', async () => {
  for (const admission of [{ rejection: 401 }, { peer: { principal: { kind: 'guest' } } }]) {
    const handler = createSettingsPanelHandler({ admit: () => admission })
    for (const method of ['GET', 'POST']) {
      const result = await request(handler, method, method === 'POST' ? { action: 'clean' } : undefined)
      assert.equal(result.status, admission.rejection ?? 403)
      assert.equal(result.headers['cache-control'], 'no-store')
    }
  }
})

test('one-click cleanup removes finished archives and keeps running or unfinished ones', async () => {
  await makeTask('completed', 'session-completed')
  await makeTask('running', 'session-running')
  await makeTask('awaiting-merge', 'session-unfinished')
  const completedTurn = await writeTurn('session-completed', { size: 1024 })
  const completedRecord = await store.writeSessionRecord('session-completed', '# Completed worker session\n')
  const runningTurn = await writeTurn('session-running', { size: 1024 })
  const runningRecord = await store.writeSessionRecord('session-running', '# Running worker session\n')
  const unfinishedTurn = await writeTurn('session-unfinished', { size: 1024 })
  const finishedBytes = (await stat(completedTurn)).size + (await stat(completedRecord)).size

  const result = await request(ownerHandler(), 'POST', { action: 'clean' })
  assert.equal(result.status, 200)
  const archive = JSON.parse(result.body).archive
  assert.deepEqual(archive.cleaned, { bytes: finishedBytes, entries: 2 })
  assert.equal(archive.usage.entries, 3)
  assert.ok(archive.usage.bytes > 0)

  await assert.rejects(readFile(completedTurn, 'utf8'), { code: 'ENOENT' })
  await assert.rejects(readFile(completedRecord, 'utf8'), { code: 'ENOENT' })
  assert.equal(JSON.parse(await readFile(runningTurn, 'utf8')).source.sessionId, 'session-running')
  assert.equal(await readFile(runningRecord, 'utf8'), '# Running worker session\n')
  assert.equal(JSON.parse(await readFile(unfinishedTurn, 'utf8')).source.sessionId, 'session-unfinished')
})

test('saving an archive limit cleans the oldest archives until the total fits', async () => {
  await makeTask('running', 'session-protected')
  await makeTask('completed', 'session-oldest')
  await makeTask('completed', 'session-middle')
  await makeTask('completed', 'session-newest')
  const mib = 1024 ** 2
  const protectedPath = await writeTurn('session-protected', { size: 4 * mib, mtime: new Date('2026-01-01T00:00:00.000Z') })
  const oldestPath = await writeTurn('session-oldest', { size: 4 * mib, mtime: new Date('2026-01-02T00:00:00.000Z') })
  const middlePath = await writeTurn('session-middle', { size: 4 * mib, mtime: new Date('2026-01-03T00:00:00.000Z') })
  const newestPath = await writeTurn('session-newest', { size: 4 * mib, mtime: new Date('2026-01-04T00:00:00.000Z') })
  assert.ok((await store.archive.usage()).bytes > 10 * mib)

  const result = await request(ownerHandler(), 'POST', {
    workerModel: null, maxWorkers: 3, archiveLimitBytes: 10 * mib,
  })
  assert.equal(result.status, 200)
  const saved = JSON.parse(result.body)
  assert.equal(saved.settings.archiveLimitBytes, 10 * mib)
  assert.equal(saved.archive.cleaned.entries, 2)
  assert.ok(saved.archive.cleaned.bytes >= 8 * mib)
  assert.ok(saved.archive.usage.bytes <= 10 * mib)
  assert.equal(saved.archive.usage.entries, 2)
  assert.equal((await readWorkerSettings()).archiveLimitBytes, 10 * mib)

  await assert.rejects(readFile(oldestPath, 'utf8'), { code: 'ENOENT' })
  await assert.rejects(readFile(middlePath, 'utf8'), { code: 'ENOENT' })
  assert.equal(JSON.parse(await readFile(protectedPath, 'utf8')).source.sessionId, 'session-protected')
  assert.equal(JSON.parse(await readFile(newestPath, 'utf8')).source.sessionId, 'session-newest')
})

test('protected session ids cover running, unfinished and unknown statuses', () => {
  const tasks = [
    { status: 'completed', workerSessionId: 'completed' },
    { status: 'merged', workerSessionId: 'merged' },
    { status: 'cancelled', workerSessionId: 'cancelled' },
    { status: 'running', workerSessionId: 'running' },
    { status: 'awaiting-merge', workerSessionId: 'awaiting' },
    { status: 'review-required', workerSessionId: 'review' },
    { status: 'failed', workerSessionId: 'failed' },
    { status: 'something-new', workerSessionId: 'unknown' },
    { status: 'running' },
  ]
  assert.deepEqual(protectedSessionIds(tasks),
    ['running', 'awaiting', 'review', 'failed', 'unknown'])
})

test('derived completed views release archives that the read path no longer writes', () => {
  const tasks = [
    { id: 'a', status: 'awaiting-merge', workerSessionId: 'merged' },
    { id: 'b', status: 'review-required', workerSessionId: 'delivered' },
    { id: 'c', status: 'awaiting-ci', workerSessionId: 'open' },
  ]
  const views = new Map([
    ['a', { status: 'completed' }],
    ['b', { status: 'answer' }],
    ['c', { status: 'unmerged' }],
  ])
  assert.deepEqual(completionProjectedTasks(tasks, views).map(task => [task.id, task.status]),
    [['a', 'completed'], ['b', 'completed'], ['c', 'awaiting-ci']])
  assert.deepEqual(protectedSessionIds(completionProjectedTasks(tasks, views)), ['open'])
  assert.deepEqual(completionProjectedTasks(tasks, undefined), tasks)
})

test('quota enforcement uses the saved byte limit and keeps protected sessions', async () => {
  const calls = []
  const archive = {
    async usage() { return { bytes: 20, entries: 1 } },
    async clean(options) {
      calls.push(options)
      return { before: { bytes: 20, entries: 1 }, after: { bytes: 10, entries: 1 }, removed: { bytes: 10, entries: 0 } }
    },
  }
  const tasks = [{ status: 'running', workerSessionId: 'live' }, { status: 'completed', workerSessionId: 'done' }]
  const result = await enforceArchiveQuota(archive, {
    readSettings: async () => ({ archiveLimitBytes: 10 }),
    tasks: async () => tasks,
  })
  assert.deepEqual(calls, [{ limitBytes: 10, keepSessionIds: ['live'] }])
  assert.equal(result.removed.bytes, 10)
  assert.equal(await enforceArchiveQuota(archive, {
    readSettings: async () => ({ archiveLimitBytes: null }),
    tasks: async () => tasks,
  }), undefined)
  assert.equal(calls.length, 1)
  assert.deepEqual(await enforceArchiveLimit(archive, null, tasks),
    { before: { bytes: 20, entries: 1 }, after: { bytes: 20, entries: 1 }, removed: { bytes: 0, entries: 0 } })
})
