import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test from 'node:test'
import { validateDispatchArguments, validateRemoveArguments } from '../src/validation.js'

const project = resolve('projects', 'alpha')

test('mode=answer answers directly and takes no project', () => {
  assert.deepEqual(validateDispatchArguments({ mode: 'answer' }), { delegate: false, mode: 'answer' })
  assert.deepEqual(validateDispatchArguments({ mode: 'answer', title: 'ignored' }), { delegate: false, mode: 'answer' })
  assert.throws(() => validateDispatchArguments({ mode: 'answer', project }), /project is only accepted/)
})

test('mode is required and limited to change, report, answer, and merge', () => {
  assert.throws(() => validateDispatchArguments({}), /mode/)
  assert.throws(() => validateDispatchArguments({ delegate: false, reason: 'old interface' }), /mode/)
  assert.throws(() => validateDispatchArguments({ mode: 'docs' }), /mode/)
  assert.throws(() => validateDispatchArguments({ mode: 'remove' }), /mode/)
})

test('change and report require title, project and task', () => {
  for (const mode of ['change', 'report']) {
    assert.throws(() => validateDispatchArguments({ mode, project, task: 'do it' }), /title/)
    assert.throws(() => validateDispatchArguments({ mode, title: 't', task: 'do it' }), /project/)
    assert.throws(() => validateDispatchArguments({ mode, project: 'relative/project', title: 't', task: 'do it' }), /project/)
    assert.throws(() => validateDispatchArguments({ mode, project: 'bad project', title: 't', task: 'do it' }), /project/)
    assert.throws(() => validateDispatchArguments({ mode, project, title: 't' }), /task/)
  }
})

test('change and report keep their mode, absolute project and trim the task text', () => {
  const args = { project, title: ' t ', task: ' do it ' }
  assert.deepEqual(validateDispatchArguments({ ...args, mode: 'change', worktreeName: ' fix-plan-color ' }), {
    delegate: true,
    title: 't',
    project,
    task: 'do it',
    mode: 'change',
    land: false,
    worktreeName: 'fix-plan-color',
  })
  assert.equal(validateDispatchArguments({ ...args, mode: 'report' }).mode, 'report')
})

test('change and merge require a readable English worktree name', () => {
  const args = { project, title: 't', task: 'do it' }
  for (const mode of ['change', 'merge']) {
    assert.throws(() => validateDispatchArguments({ ...args, mode }), /worktreeName is required/)
    assert.throws(() => validateDispatchArguments({ ...args, mode, worktreeName: '' }), /worktreeName must be/)
    assert.throws(() => validateDispatchArguments({ ...args, mode, worktreeName: 'Fix Plan' }), /worktreeName must be/)
    assert.throws(() => validateDispatchArguments({ ...args, mode, worktreeName: 'fix--plan' }), /worktreeName must be/)
    assert.throws(() => validateDispatchArguments({ ...args, mode, worktreeName: '修复计划' }), /worktreeName must be/)
    assert.throws(() => validateDispatchArguments({ ...args, mode, worktreeName: 'fix-plan-color-and-more' }), /worktreeName must be/)
    assert.throws(() => validateDispatchArguments({ ...args, mode, worktreeName: 'a'.repeat(33) }), /worktreeName must be/)
  }
  assert.equal(validateDispatchArguments({ ...args, mode: 'merge', land: true, worktreeName: 'merge-branches', branches: ['sl-one'] }).worktreeName, 'merge-branches')
  assert.throws(
    () => validateDispatchArguments({ ...args, mode: 'report', worktreeName: 'fix-plan-color' }),
    /worktreeName is only accepted for change and merge/,
  )
})

test('land defaults to false, accepts true, and rejects other values or report tasks', () => {
  const args = { mode: 'change', worktreeName: 'change-notes', project, title: 't', task: 'do it' }
  assert.equal(validateDispatchArguments(args).land, false)
  assert.equal(validateDispatchArguments({ ...args, land: true }).land, true)
  assert.throws(() => validateDispatchArguments({ ...args, land: 'yes' }), /land/)
  assert.throws(
    () => validateDispatchArguments({ mode: 'report', project, title: 't', task: 'do it', land: true }),
    /report-only tasks cannot be authorized to land/,
  )
})

test('merge dispatches require land, make targets optional, and keep branches in order without duplicates', () => {
  const args = { mode: 'merge', project, title: 'Merge branches', worktreeName: 'merge-branches', task: 'merge these', land: true }
  assert.throws(() => validateDispatchArguments({ ...args, land: false }), /merge tasks require land=true/)
  assert.equal(validateDispatchArguments(args).branches, undefined)
  assert.equal(validateDispatchArguments({ ...args, branches: [] }).branches, undefined)
  assert.throws(() => validateDispatchArguments({ ...args, branches: 'sl-one' }), /array of branch names/)
  assert.throws(() => validateDispatchArguments({ ...args, branches: ['bad branch'] }), /merge target/)
  assert.throws(() => validateDispatchArguments({ ...args, branches: ['-bad'] }), /merge target/)
  assert.deepEqual(validateDispatchArguments({
    ...args,
    branches: ['sl-one', 'a4939a132f499bb4', 'sl-one'],
  }).branches, ['sl-one', 'a4939a132f499bb4'])
  assert.throws(() => validateDispatchArguments({ ...args, mode: 'change', branches: ['sl-one'] }), /only accepted for merge tasks/)
  assert.equal(validateDispatchArguments(args).operation, 'merge')
  assert.equal(validateDispatchArguments({ ...args, operation: 'merge' }).operation, 'merge')
  assert.deepEqual(validateDispatchArguments({ ...args, operation: 'revert', branches: ['sl-one'] }).branches, ['sl-one'])
  assert.equal(validateDispatchArguments({ ...args, operation: 'revert', branches: ['sl-one'] }).operation, 'revert')
  assert.throws(() => validateDispatchArguments({ ...args, operation: 'revert' }), /operation=revert requires branches/)
  assert.throws(() => validateDispatchArguments({ ...args, operation: 'reset', branches: ['sl-one'] }), /operation must be merge, revert, or pull-request/)
  assert.equal(validateDispatchArguments({ ...args, operation: 'pull-request' }).operation, 'pull-request')
  assert.equal(validateDispatchArguments({ ...args, operation: 'pull-request' }).branches, undefined)
  assert.deepEqual(validateDispatchArguments({ ...args, operation: 'pull-request', branches: ['sl-one'] }).branches, ['sl-one'])
  assert.throws(() => validateDispatchArguments({ ...args, operation: 'revert', branches: ['bad branch'] }), /revert target/)
  assert.throws(() => validateDispatchArguments({ ...args, mode: 'change', operation: 'merge' }), /operation is only accepted for merge tasks/)
})

test('remove_worker_branches needs only branches and accepts an optional absolute project', () => {
  assert.deepEqual(validateRemoveArguments({
    branches: ['sl-one', 'a4939a132f499bb4', 'sl-one'],
  }), {
    branches: ['sl-one', 'a4939a132f499bb4'],
  })
  assert.deepEqual(validateRemoveArguments({
    branches: ['sl-one'], project,
  }), {
    branches: ['sl-one'],
    project,
  })
  assert.throws(() => validateRemoveArguments({ project: 'relative', branches: ['sl-one'] }), /project/)
  assert.throws(() => validateRemoveArguments({ branches: [] }), /branches/)
  assert.throws(() => validateRemoveArguments({}), /branches/)
  assert.throws(() => validateRemoveArguments({ branches: ['bad branch'] }), /remove target/)
  assert.throws(() => validateRemoveArguments({ branches: ['-bad'] }), /remove target/)
  assert.throws(() => validateRemoveArguments({ branches: Array.from({ length: 21 }, (_, index) => `sl-${index}`) }), /at most 20/)
})
