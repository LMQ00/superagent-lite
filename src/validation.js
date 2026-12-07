import { isAbsolute, resolve } from 'node:path'

const MODES = ['change', 'report', 'answer', 'merge', 'remove']
// A merge task is the singleton git-operation mode: one worker merges some
// branches and reverts the merge of others, and the plugin performs the
// reviewed result after the worker ends.
const OPERATIONS = ['merge', 'revert']
const BRANCH_NAME = /^[A-Za-z0-9._/-]{1,200}$/
const TASK_ID = /^[a-f0-9]{16}$/
const MAX_TARGETS = 20
const WORKTREE_NAME = /^[a-z]+(?:-[a-z0-9]+){0,3}$/

function validateWorktreeName(value, mode) {
  if (mode !== 'change' && mode !== 'merge') {
    if (value !== undefined) throw new TypeError('worktreeName is only accepted for change and merge tasks')
    return undefined
  }
  if (typeof value !== 'string') throw new TypeError('worktreeName is required')
  const name = value.trim()
  if (name.length > 32 || !WORKTREE_NAME.test(name)) {
    throw new RangeError('worktreeName must be 1-4 lowercase English kebab-case words, at most 32 characters')
  }
  return name
}

// The project parameter is the project root the task belongs to, the same
// absolute path the task panel uses to filter projects. It decides the worker's
// project scope, independent of the Router's own working directory.
function validateProject(value) {
  if (typeof value !== 'string') throw new TypeError('project must be an absolute path')
  const project = value.trim()
  if (!project || project.includes('\0') || !isAbsolute(project)) {
    throw new TypeError('project must be an absolute path')
  }
  return resolve(project)
}

function validateTargets(value, mode, required = true) {
  if (value === undefined) {
    if (required) throw new TypeError('branches must list at least one branch or task ID')
    return undefined
  }
  if (!Array.isArray(value)) throw new TypeError('branches must be an array of branch names or task IDs')
  if (value.length === 0) {
    if (required) throw new TypeError('branches must list at least one branch or task ID')
    return undefined
  }
  if (value.length > MAX_TARGETS) throw new RangeError(`branches must list at most ${MAX_TARGETS} targets`)
  const targets = value.map(target => typeof target === 'string' ? target.trim() : '')
  for (const target of targets) {
    if (!TASK_ID.test(target) && (!BRANCH_NAME.test(target) || target.startsWith('-'))) {
      throw new TypeError(`each ${mode} target must be a branch name or a 16-character task ID`)
    }
  }
  return [...new Set(targets)]
}

export function validateDispatchArguments(args) {
  const mode = args?.mode
  if (!MODES.includes(mode)) throw new TypeError('mode must be change, report, answer, merge, or remove')
  if (mode === 'answer') {
    if (args.project !== undefined) throw new TypeError('project is only accepted for change, report, merge, or remove tasks')
    if (args.operation !== undefined) throw new TypeError('operation is only accepted for merge tasks')
    return { delegate: false, mode }
  }
  if (mode === 'remove') {
    if (args.land !== undefined) throw new TypeError('land is only accepted for change, report, or merge tasks')
    if (args.worktreeName !== undefined) throw new TypeError('worktreeName is only accepted for change and merge tasks')
    if (args.operation !== undefined) throw new TypeError('operation is only accepted for merge tasks')
    return {
      delegate: false, mode, branches: validateTargets(args.branches, 'remove'),
      ...(args.project === undefined ? {} : { project: validateProject(args.project) }),
    }
  }
  const project = validateProject(args.project)
  if (typeof args.title !== 'string') throw new TypeError('title is required')
  if (typeof args.task !== 'string') throw new TypeError('task is required')
  const title = args.title.trim()
  const task = args.task.trim()
  if (!title || title.length > 120) throw new RangeError('title must be 1-120 characters')
  if (!task || task.length > 20000) throw new RangeError('task must be 1-20000 characters')
  const land = validateLandFlag(args.land)
  const worktreeName = validateWorktreeName(args.worktreeName, mode)
  if (mode === 'report' && land) throw new TypeError('report-only tasks cannot be authorized to land')
  if (mode === 'merge') {
    if (!land) throw new TypeError('merge tasks require land=true')
    const operation = args.operation === undefined ? 'merge' : args.operation
    if (!OPERATIONS.includes(operation)) throw new TypeError('operation must be merge or revert')
    if (operation === 'revert' && args.branches === undefined) {
      throw new TypeError('operation=revert requires branches naming at least one merged branch or task ID')
    }
    return {
      delegate: true, title, project, task, mode, land, worktreeName, operation,
      branches: validateTargets(args.branches, operation, operation === 'revert'),
    }
  }
  if (args.operation !== undefined) throw new TypeError('operation is only accepted for merge tasks')
  if (args.branches !== undefined) throw new TypeError('branches are only accepted for merge and remove tasks')
  return {
    delegate: true, title, project, task, mode, land,
    ...(worktreeName ? { worktreeName } : {}),
  }
}

export function validateLandFlag(value) {
  if (value !== undefined && typeof value !== 'boolean') throw new TypeError('land must be true or false')
  return value === true
}
