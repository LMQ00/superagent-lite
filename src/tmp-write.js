import { mkdir } from 'node:fs/promises'
import { resolve, sep } from 'node:path'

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
