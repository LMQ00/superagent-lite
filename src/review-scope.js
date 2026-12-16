import { resolve, sep } from 'node:path'

// The reviewer reads the change itself, so the prompt carries no patch. This
// module defines that change as the worktree plus base..head. The reviewer may
// inspect anything and run any command, with one exception: git commands that
// create or change branches, refs, history, or the index are refused. Read-only
// subcommands pass, and mixed subcommands (branch, tag, stash, ...) are decided
// by their arguments, since `git branch dev` creates a branch. It also remembers
// which calls actually covered the change, because a verdict without evidence is
// rejected.

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'pwsh', 'powershell'])
const WRAPPERS = new Set([
  'sudo', 'env', 'command', 'exec', 'nohup', 'nice', 'time', 'timeout', 'stdbuf',
  'eval', 'xargs', 'watch', 'setsid', 'parallel', 'find',
])
const GIT_OPTION_VALUES = new Set(['-c', '-C', '--namespace', '--exec-path', '--config-env', '--git-dir', '--work-tree'])
// Subcommands that only read the repository and never move a branch, a ref, the
// index, or history. Anything not listed here is refused unless one of the
// argument-based readers below proves that the invocation is read-only.
const READ_ONLY_GIT_SUBCOMMANDS = new Set([
  'blame', 'cat-file', 'check-attr', 'check-ignore', 'check-ref-format', 'cherry',
  'count-objects', 'describe', 'diff', 'diff-files', 'diff-index', 'diff-tree',
  'for-each-ref', 'fsck', 'get-tar-commit-id', 'grep', 'help', 'log', 'ls-files',
  'ls-remote', 'ls-tree', 'merge-base', 'name-rev', 'patch-id', 'range-diff',
  'rev-list', 'rev-parse', 'shortlog', 'show', 'show-branch', 'show-index',
  'show-ref', 'status', 'var', 'verify-commit', 'verify-pack', 'verify-tag',
  'version', 'whatchanged',
])
const BRANCH_WRITE_LONG_FLAGS = new Set([
  '--copy', '--create-reflog', '--delete', '--edit-description', '--force', '--move',
  '--no-track', '--recurse-submodules', '--set-upstream-to', '--track', '--unset-upstream',
])
const BRANCH_WRITE_SHORT_FLAGS = new Set(['c', 'C', 'd', 'D', 'f', 'm', 'M', 'u'])
const BRANCH_LIST_LONG_FLAGS = new Set([
  '--contains', '--list', '--merged', '--no-contains', '--no-merged', '--points-at',
])
const BRANCH_VALUE_OPTIONS = new Set([
  '--abbrev', '--color', '--column', '--contains', '--format', '--merged',
  '--no-contains', '--no-merged', '--points-at', '--sort',
])
const TAG_WRITE_LONG_FLAGS = new Set([
  '--annotate', '--create-reflog', '--delete', '--edit', '--file', '--force',
  '--local-user', '--message', '--sign',
])
const TAG_WRITE_SHORT_FLAGS = new Set(['a', 'd', 'e', 'f', 'F', 'm', 's', 'u'])
const TAG_LIST_LONG_FLAGS = new Set([
  '--contains', '--list', '--merged', '--no-contains', '--no-merged', '--points-at',
  '--verify',
])
const TAG_VALUE_OPTIONS = new Set([
  '--color', '--column', '--contains', '--format', '--merged', '--no-contains',
  '--no-merged', '--points-at', '--sort',
])
const CONFIG_WRITE_LONG_FLAGS = new Set([
  '--add', '--edit', '--remove-section', '--rename-section', '--replace-all',
  '--unset', '--unset-all',
])
const CONFIG_READ_LONG_FLAGS = new Set([
  '--get', '--get-all', '--get-regexp', '--get-urlmatch', '--includes', '--list',
  '--name-only', '--no-includes', '--show-origin', '--show-scope',
])
const CONFIG_VALUE_OPTIONS = new Set(['-f', '--blob', '--default', '--file', '--type'])
const STASH_VALUE_OPTIONS = new Set(['-m', '--message'])
const NOTES_VALUE_OPTIONS = new Set(['-C', '-F', '-c', '-m', '--file', '--message', '--ref', '--reuse-message', '--reedit-message'])
const SUBMODULE_VALUE_OPTIONS = new Set(['-b', '-j', '--branch', '--depth', '--jobs', '--name', '--reference'])
const PATCH_FLAGS = new Set(['-p', '-u', '--patch', '--patch-with-stat', '--raw'])

function optionName(token) {
  return token.startsWith('--') ? token.split('=')[0] : token
}

function shortFlagLetters(token) {
  if (!token.startsWith('-') || token.startsWith('--') || token === '-') return []
  return [...token.slice(1)]
}

function hasLongFlag(args, flags) {
  return args.some(token => token.startsWith('--') && flags.has(optionName(token)))
}

function hasShortFlag(args, letters) {
  return args.some(token => shortFlagLetters(token).some(letter => letters.has(letter)))
}

// Positional arguments, skipping `--` and the values of the given options so
// `git branch --sort refname` is not mistaken for a branch name.
function positionalArgs(args, valueOptions) {
  const result = []
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]
    if (token === '--') {
      result.push(...args.slice(index + 1))
      break
    }
    if (token.startsWith('-') && token !== '-') {
      if (!token.includes('=') && valueOptions.has(token)) index += 1
      continue
    }
    result.push(token)
  }
  return result
}

// A branch name argument creates a branch unless a listing flag selected list
// mode; `git branch -a dev` is refused even though git itself rejects it.
function readOnlyBranch(args) {
  if (hasLongFlag(args, BRANCH_WRITE_LONG_FLAGS) || hasShortFlag(args, BRANCH_WRITE_SHORT_FLAGS)) return false
  if (positionalArgs(args, BRANCH_VALUE_OPTIONS).length === 0) return true
  return hasLongFlag(args, BRANCH_LIST_LONG_FLAGS) || hasShortFlag(args, new Set(['l']))
}

function readOnlyTag(args) {
  if (hasLongFlag(args, TAG_WRITE_LONG_FLAGS) || hasShortFlag(args, TAG_WRITE_SHORT_FLAGS)) return false
  if (positionalArgs(args, TAG_VALUE_OPTIONS).length === 0) return true
  return hasLongFlag(args, TAG_LIST_LONG_FLAGS) || hasShortFlag(args, new Set(['l', 'n', 'v']))
}

function readOnlyStash(args) {
  const action = positionalArgs(args, STASH_VALUE_OPTIONS)[0]
  return action === 'list' || action === 'show'
}

function readOnlyWorktree(args) {
  return positionalArgs(args, new Set())[0] === 'list'
}

function readOnlyRemote(args) {
  const action = positionalArgs(args, new Set())[0]
  return action === undefined || action === 'show' || action === 'get-url'
}

function readOnlyConfig(args) {
  if (hasLongFlag(args, CONFIG_WRITE_LONG_FLAGS) || hasShortFlag(args, new Set(['e']))) return false
  if (hasLongFlag(args, CONFIG_READ_LONG_FLAGS) || hasShortFlag(args, new Set(['l']))) return true
  // `git config <key>` reads the value; a second positional argument writes it.
  return positionalArgs(args, CONFIG_VALUE_OPTIONS).length <= 1
}

function readOnlyReflog(args) {
  const action = positionalArgs(args, new Set())[0]
  return action === undefined || action === 'show' || action === 'exists'
}

function readOnlyNotes(args) {
  const action = positionalArgs(args, NOTES_VALUE_OPTIONS)[0]
  return action === undefined || action === 'list' || action === 'show' || action === 'get-ref'
}

function readOnlyBisect(args) {
  const action = positionalArgs(args, new Set())[0]
  return action === 'log' || action === 'view' || action === 'visualize'
}

function readOnlySubmodule(args) {
  const action = positionalArgs(args, SUBMODULE_VALUE_OPTIONS)[0]
  return action === 'status' || action === 'summary'
}

function readOnlyHashObject(args) {
  return !args.includes('-w')
}

const GIT_ARGUMENT_READERS = new Map([
  ['bisect', readOnlyBisect],
  ['branch', readOnlyBranch],
  ['config', readOnlyConfig],
  ['hash-object', readOnlyHashObject],
  ['notes', readOnlyNotes],
  ['reflog', readOnlyReflog],
  ['remote', readOnlyRemote],
  ['stash', readOnlyStash],
  ['submodule', readOnlySubmodule],
  ['tag', readOnlyTag],
  ['worktree', readOnlyWorktree],
])

function splitSegments(command) {
  const segments = []
  let current = ''
  let quote
  for (let index = 0; index < command.length; index += 1) {
    const character = command[index]
    if (quote) {
      current += character
      if (character === quote && command[index - 1] !== '\\') quote = undefined
      continue
    }
    if (character === '"' || character === "'") {
      quote = character
      current += character
      continue
    }
    if (character === '\n' || character === ';' || character === '&' || character === '|') {
      if ((character === '&' || character === '|') && command[index + 1] === character) index += 1
      segments.push(current)
      current = ''
      continue
    }
    current += character
  }
  segments.push(current)
  return segments.filter(segment => segment.trim().length > 0)
}

function tokenize(segment) {
  const tokens = []
  let current = ''
  let quote
  let active = false
  for (const character of segment) {
    if (quote) {
      if (character === quote) quote = undefined
      else current += character
      active = true
      continue
    }
    if (character === '"' || character === "'") {
      quote = character
      active = true
      continue
    }
    if (/\s/.test(character)) {
      if (active) {
        tokens.push(current)
        current = ''
        active = false
      }
      continue
    }
    current += character
    active = true
  }
  if (active) tokens.push(current)
  return tokens
}

function stripAssignments(tokens) {
  let index = 0
  while (index < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index])) index += 1
  return tokens.slice(index)
}

function commandName(token) {
  const base = token.split(/[\\/]/).pop() ?? token
  return base.replace(/^[^A-Za-z0-9._-]+/, '').replace(/\.exe$/i, '').toLowerCase()
}

function isShellScriptFlag(token) {
  return token === '/c' || /^-[a-z]*c$/i.test(token) || token.toLowerCase() === '-command'
}

// Skips git's global options so `git -C path --no-pager commit` is still seen.
function gitSubcommand(tokens, start) {
  let index = start + 1
  while (index < tokens.length) {
    const token = tokens[index]
    if (token === '--') {
      index += 1
      break
    }
    if (GIT_OPTION_VALUES.has(token)) {
      index += 2
      continue
    }
    if (token.startsWith('--') && token.includes('=')) {
      index += 1
      continue
    }
    if (token.startsWith('-')) {
      index += 1
      continue
    }
    break
  }
  return { subcommand: tokens[index]?.toLowerCase(), args: tokens.slice(index + 1) }
}

function gitWriteSubcommand(tokens, start) {
  const { subcommand, args } = gitSubcommand(tokens, start)
  if (!subcommand) return undefined
  if (READ_ONLY_GIT_SUBCOMMANDS.has(subcommand)) return undefined
  const reader = GIT_ARGUMENT_READERS.get(subcommand)
  if (reader?.(args)) return undefined
  return subcommand
}

export function gitWriteSubcommandFromArgs(args) {
  return gitWriteSubcommand(['git', ...args], 0)
}

function gitDenial(tokens, start) {
  const subcommand = gitWriteSubcommand(tokens, start)
  return subcommand
    ? `Review scope: the reviewer may not create or change git branches, history, or repository state; "git ${subcommand}" is refused.`
    : undefined
}

function inspectSegment(segment) {
  const tokens = stripAssignments(tokenize(segment))
  if (tokens.length === 0) return undefined
  const name = commandName(tokens[0])
  if (SHELLS.has(name)) {
    const flagIndex = tokens.findIndex((token, index) => index > 0 && isShellScriptFlag(token))
    if (flagIndex > 0) return inspectCommand(tokens.slice(flagIndex + 1).join(' '))
    return undefined
  }
  if (WRAPPERS.has(name)) {
    if (name === 'eval') return inspectCommand(tokens.slice(1).join(' '))
    const gitIndex = tokens.findIndex((token, index) => index > 0 && commandName(token) === 'git')
    return gitIndex > 0 ? gitDenial(tokens, gitIndex) : undefined
  }
  if (name === 'git') return gitDenial(tokens, 0)
  return undefined
}

function nestedCommands(command) {
  const nested = []
  const pattern = /[$(<]?\(([^()]*)\)|`([^`]*)`/g
  let match
  while ((match = pattern.exec(command)) !== null) {
    nested.push(match[1] ?? match[2] ?? '')
  }
  return nested.filter(content => content.trim().length > 0)
}

function inspectCommand(command) {
  for (const nested of nestedCommands(command)) {
    const denial = inspectCommand(nested)
    if (denial) return denial
  }
  for (const segment of splitSegments(command)) {
    const denial = inspectSegment(segment)
    if (denial) return denial
  }
  return undefined
}

export function createReviewScope({ worktree, baseCommit, headCommit, changedFiles = [], workspace = false }) {
  const root = resolve(worktree)
  const changed = new Set(changedFiles.map(file => resolve(root, file)))
  const evidence = { diff: false, file: false }

  function insideRoot(file) {
    if (typeof file !== 'string' || !file) return false
    const path = resolve(root, file)
    return path === root || path.startsWith(`${root}${sep}`)
  }

  function revisionRole(token) {
    if (token === 'HEAD') return 'head'
    if (typeof baseCommit === 'string' &&
        (token === baseCommit || (token.length >= 7 && baseCommit.startsWith(token)))) return 'base'
    if (typeof headCommit === 'string' &&
        (token === headCommit || (token.length >= 7 && headCommit.startsWith(token)))) return 'head'
    return undefined
  }

  function rangeRoles(token) {
    const parts = token.replace('...', '..').split('..')
    if (parts.length < 2 || !parts[0] || !parts[1]) return undefined
    const from = revisionRole(parts[0])
    const to = revisionRole(parts[1])
    return from && to ? new Set([from, to]) : undefined
  }

  function diffEvidence(args) {
    const roles = new Set()
    for (const argument of args) {
      if (argument.startsWith('-')) continue
      const range = rangeRoles(argument)
      if (range) {
        for (const role of range) roles.add(role)
        continue
      }
      const role = revisionRole(argument)
      if (role) roles.add(role)
    }
    return roles.has('base') && roles.has('head')
  }

  function showEvidence(args) {
    return args.some(argument => {
      if (argument.startsWith('-')) return false
      return revisionRole(argument.split(':')[0]) === 'head'
    })
  }

  function logEvidence(args) {
    const patch = args.some(argument => PATCH_FLAGS.has(argument) ||
      argument.startsWith('-U') || argument.startsWith('--unified'))
    if (!patch) return false
    return args.some(argument => {
      const range = rangeRoles(argument)
      return range?.has('base') && range?.has('head')
    })
  }

  function gitEvidence(tokens, start) {
    const { subcommand, args } = gitSubcommand(tokens, start)
    if (subcommand === 'diff') return diffEvidence(args)
    if (subcommand === 'show') return showEvidence(args)
    if (subcommand === 'log') return logEvidence(args)
    return false
  }

  function segmentEvidence(segment) {
    const tokens = stripAssignments(tokenize(segment))
    if (tokens.length === 0) return false
    const name = commandName(tokens[0])
    if (SHELLS.has(name)) {
      const flagIndex = tokens.findIndex((token, index) => index > 0 && isShellScriptFlag(token))
      return flagIndex > 0 ? commandEvidence(tokens.slice(flagIndex + 1).join(' ')) : false
    }
    if (WRAPPERS.has(name)) {
      if (name === 'eval') return commandEvidence(tokens.slice(1).join(' '))
      const gitIndex = tokens.findIndex((token, index) => index > 0 && commandName(token) === 'git')
      return gitIndex > 0 ? gitEvidence(tokens, gitIndex) : false
    }
    if (name === 'git') return gitEvidence(tokens, 0)
    return false
  }

  function commandEvidence(command) {
    if (typeof command !== 'string') return false
    if (nestedCommands(command).some(commandEvidence)) return true
    return splitSegments(command).some(segmentEvidence)
  }

  return {
    worktree: root,
    baseCommit,
    headCommit,
    changedFiles: changed,

    checkCommand(command) {
      if (typeof command !== 'string' || command.trim().length === 0) return undefined
      return inspectCommand(command)
    },

    record(name, input) {
      if (name === 'bash' || name === 'pwsh') {
        if (commandEvidence(input?.command)) evidence.diff = true
        return
      }
      if (name === 'read' || name === 'read_image') {
        const file = input?.file_path
        if (typeof file === 'string' &&
            (workspace ? insideRoot(file) : changed.has(resolve(root, file)))) evidence.file = true
        return
      }
      if (name === 'grep' && typeof input?.path === 'string' &&
          (workspace ? insideRoot(input.path) : changed.has(resolve(root, input.path)))) {
        evidence.file = true
      }
    },

    hasEvidence() {
      return evidence.diff || evidence.file
    },
  }
}
