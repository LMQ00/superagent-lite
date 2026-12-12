import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { createProjectStore } from '../src/project-store.js'

const root = await mkdtemp(join(tmpdir(), 'superagent-lite-projects-'))
after(() => rm(root, { recursive: true, force: true }))

test('remembered project roots survive without a Task record', async () => {
  const store = createProjectStore(join(root, 'one'))
  assert.deepEqual(await store.read(), [])
  await store.remember('/work/one')
  await store.remember('/work/two')
  await store.remember('/work/one')
  assert.deepEqual(await store.read(), ['/work/two', '/work/one'])
  assert.deepEqual(JSON.parse(await readFile(store.path, 'utf8')), ['/work/two', '/work/one'])
})

test('concurrent remembers keep every project root', async () => {
  const store = createProjectStore(join(root, 'concurrent'))
  await Promise.all([store.remember('/work/one'), store.remember('/work/two'), store.remember('/work/three')])
  assert.deepEqual(new Set(await store.read()), new Set(['/work/one', '/work/two', '/work/three']))
})

test('a project root must be an absolute path', async () => {
  const store = createProjectStore(join(root, 'invalid'))
  for (const value of ['work/one', '', '.', '/work/\0one']) {
    await assert.rejects(store.remember(value), /absolute path/)
  }
  assert.deepEqual(await store.read(), [])
})

test('a missing or corrupt project list reads as empty and the next write recovers', async () => {
  const store = createProjectStore(join(root, 'corrupt'))
  assert.deepEqual(await store.read(), [])
  await mkdir(join(root, 'corrupt'), { recursive: true })
  await writeFile(store.path, '{not json', 'utf8')
  assert.deepEqual(await store.read(), [])
  await store.remember('/work/one')
  assert.deepEqual(await store.read(), ['/work/one'])
})
