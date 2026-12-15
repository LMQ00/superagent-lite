import { mkdir } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import { gitWriteSubcommandFromArgs } from './review-scope.js'

// Report and review roles may write scratch files under ./tmp only; every other
// path in the checkout or worktree stays off limits.
export function isTmpWrite(root, file) {
  if (typeof root !== 'string' || !root || typeof file !== 'string' || !file) return false
  const tmp = resolve(root, 'tmp')
  const target = resolve(root, file)
  return target === tmp || target.startsWith(`${tmp}${sep}`)
}

// The worker or reviewer starts with ./tmp already present, so a report or
// review does not have to create its scratch directory first.
export function ensureTmpFolder(root) {
  if (typeof root !== 'string' || !root) return Promise.resolve()
  return mkdir(resolve(root, 'tmp'), { recursive: true })
}

// `git status --porcelain` reports untracked scratch files under tmp as
// `?? tmp/...`, and `--porcelain=v2` as `? tmp/...`. Tracked files there still
// count as changes.
export function isUntrackedTmpChange(line) {
  return /^\?\?? "?tmp\//.test(line)
}

const SHELL_WRITERS = new Set([
  'rm', 'rmdir', 'unlink', 'shred', 'touch', 'mkdir', 'chmod', 'chown', 'truncate',
])
const SHELL_COPIERS = new Set(['cp', 'install', 'ln'])
const SHELL_MOVERS = new Set(['mv'])
const SHELL_MULTI_WRITERS = new Set(['tee'])
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'pwsh', 'powershell'])
const SHELL_WRAPPERS = new Set(['sudo', 'env', 'command', 'exec', 'nohup', 'nice', 'time', 'timeout'])
function shellTokens(command) {
  const tokens = []
  let current = ''
  let quote
  let escaped = false
  const push = () => {
    if (current) tokens.push(current)
    current = ''
  }
  for (let index = 0; index < command.length; index += 1) {
    const character = command[index]
    if (escaped) {
      current += character
      escaped = false
      continue
    }
    if (character === '\\' && quote !== "'") {
      escaped = true
      continue
    }
    if (quote) {
      if (character === quote) quote = undefined
      else current += character
      continue
    }
    if (character === '"' || character === "'") {
      quote = character
      continue
    }
    if (character === '>') {
      if (!/^\d+$/.test(current)) push()
      else current = ''
      if (command[index + 1] === '>') {
        tokens.push('>>')
        index += 1
      } else tokens.push('>')
      continue
    }
    if (character === ';' || character === '|' || character === '&' || character === '\n') {
      push()
      tokens.push(character)
      continue
    }
    if (/\s/.test(character)) {
      push()
      continue
    }
    current += character
  }
  push()
  return tokens
}

function optionArgs(args) {
  return args.filter(arg => !arg.startsWith('-'))
}

function insideTmp(root, target) {
  if (!target) return true
  if (target.startsWith('&') || /^\/dev\/(?:null|stdout|stderr|tty)$/.test(target)) return true
  if (target === '-') return true
  return isTmpWrite(root, target)
}

function copyDestination(args) {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '-t' || arg === '--target-directory') return args[index + 1]
    if (arg.startsWith('--target-directory=')) return arg.slice('--target-directory='.length)
    if (arg.startsWith('-t') && arg.length > 2 && !arg.startsWith('--')) return arg.slice(2)
    if (/^-[A-Za-z]*t$/.test(arg)) return args[index + 1]
  }
  const operands = optionArgs(args)
  return operands.at(-1)
}

function commandWriteDenial(name, args, root, depth) {
  if (SHELLS.has(name)) {
    const index = args.findIndex(arg =>
      arg === '-c' || /^\/[cC]$/.test(arg) || /^-[A-Za-z]*c[A-Za-z]*$/.test(arg) ||
      /^-(?:command)$/i.test(arg))
    if (index >= 0 && args[index + 1]) return checkCommandWords(args[index + 1], root, depth + 1)
    return undefined
  }
  if (SHELL_WRITERS.has(name) || SHELL_MOVERS.has(name)) {
    for (const target of optionArgs(args)) {
      if (!insideTmp(root, target)) return `${name} writes outside ./tmp: ${target}`
    }
    return undefined
  }
  if (SHELL_COPIERS.has(name)) {
    const destination = copyDestination(args)
    if (destination && !insideTmp(root, destination)) return `${name} writes outside ./tmp: ${destination}`
    return undefined
  }
  if (SHELL_MULTI_WRITERS.has(name)) {
    for (const target of optionArgs(args)) {
      if (!insideTmp(root, target)) return `${name} writes outside ./tmp: ${target}`
    }
    return undefined
  }
  if (name === 'dd') {
    for (const arg of args) {
      if (arg.startsWith('of=') && !insideTmp(root, arg.slice(3))) return `dd writes outside ./tmp: ${arg.slice(3)}`
    }
    return undefined
  }
  if (name === 'git') {
    const subcommand = gitWriteSubcommandFromArgs(args)
    if (!subcommand) return undefined
    return `git ${subcommand} changes the checkout; read-only commands only`
  }
  return undefined
}

function checkCommandWords(command, root, depth = 0) {
  if (depth > 3) return undefined
  const tokens = shellTokens(command)
  const segments = [[]]
  for (const token of tokens) {
    if (token === ';' || token === '|' || token === '&' || token === '\n') segments.push([])
    else segments.at(-1).push(token)
  }
  for (const segment of segments) {
    const words = []
    for (let index = 0; index < segment.length; index += 1) {
      const token = segment[index]
      if (token === '>' || token === '>>') {
        const target = segment[index + 1]
        if (!insideTmp(root, target)) return `shell redirection writes outside ./tmp: ${target ?? ''}`
        index += 1
        continue
      }
      words.push(token)
    }
    let start = 0
    while (start < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[start]) || SHELL_WRAPPERS.has(words[start]))) start += 1
    if (start >= words.length) continue
    const denial = commandWriteDenial(words[start], words.slice(start + 1), root, depth)
    if (denial) return denial
  }
  return undefined
}

// A conservative tripwire for report and reviewer shell commands: obvious writes
// outside ./tmp are refused, while read-only and build/test commands pass.
export function shellWriteDenial(command, root) {
  if (typeof command !== 'string' || !command.trim() || typeof root !== 'string' || !root) return undefined
  return checkCommandWords(command, root)
}
