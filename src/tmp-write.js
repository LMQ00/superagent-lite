import { resolve, sep } from 'node:path'

// Report and review roles may write scratch files under ./tmp only; every other
// path in the checkout or worktree stays off limits.
export function isTmpWrite(root, file) {
  if (typeof root !== 'string' || !root || typeof file !== 'string' || !file) return false
  const tmp = resolve(root, 'tmp')
  const target = resolve(root, file)
  return target === tmp || target.startsWith(`${tmp}${sep}`)
}

// `git status --porcelain --untracked-files=all` reports untracked scratch
// files under tmp as `?? tmp/...`. Tracked files there still count as changes.
export function isUntrackedTmpChange(line) {
  return /^\?\? "?tmp\//.test(line)
}
