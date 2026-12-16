import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const anchor = process.env.DSH_INSTALL_DIR
const config = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')

test('the bundled worktree service row uses the canonical shared id and config', () => {
  assert.doesNotMatch(config, /superagent-lite-worktree/)
  assert.match(config, /^- insert:\n {4}- id: worktree\n {6}name: '@deepseek-ai\/dsh-experimental-worktree'/)
  assert.match(config, /^ {4}- id: worktree\n {6}name: '@deepseek-ai\/dsh-experimental-worktree'[^\n]*\n {6}config:\n {8}directory: \.agents\/worktrees\n {8}namePrefix: sl-\n {8}retainOnArchive: true$/m)
  assert.equal((config.match(/name: '@deepseek-ai\/dsh-experimental-worktree'/g) ?? []).length, 1)
})

test('the worktree row composes with official forge and tool-worktree bundles under one id', { skip: !anchor }, async (t) => {
  const require = createRequire(join(anchor, 'package.json'))
  let boot
  try {
    boot = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-app-boot')).href)
  } catch {
    t.skip('installed DSH has no app-boot module')
    return
  }
  const official = []
  for (const name of ['@deepseek-ai/dsh-experimental-forge-bundle', '@deepseek-ai/dsh-experimental-tool-worktree']) {
    try {
      official.push(require.resolve(`${name}/cordis.patch.yml`))
    } catch {
      // Older supported Hosts may not ship an optional bundle; check the ones that are present.
    }
  }
  if (official.length === 0) {
    t.skip('installed DSH ships neither official worktree bundle')
    return
  }
  const ours = boot.loadOverlayPatches('test', fileURLToPath(new URL('../cordis.patch.yml', import.meta.url)))
  for (const file of official) {
    const theirs = boot.loadOverlayPatches('test', file)
    for (const layers of [[ours, theirs], [theirs, ours]]) {
      const rows = boot.composeEntries(layers)
      const providers = rows.filter(row => row.name === '@deepseek-ai/dsh-experimental-worktree')
      assert.ok(providers.length >= 2, 'both bundles insert the worktree module')
      assert.deepEqual([...new Set(providers.map(row => row.id))], ['worktree'])
      const active = Object.fromEntries(rows.map(row => [row.id, row]))
      assert.equal(Object.values(active).filter(row => row.name === '@deepseek-ai/dsh-experimental-worktree').length, 1)
    }
  }
})
