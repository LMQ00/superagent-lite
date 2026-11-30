import { resolve } from 'node:path'
import { initLanding, readGitFacts } from './landing.js'
import { updateTask } from './task-store.js'

// A live worker keeps the task snapshot it was activated with, so the switch is
// also tracked in process; the persisted record is the durable source.
const adopted = new Set()

export function gitModeAdopted(taskId) {
  return adopted.has(taskId)
}

/**
 * A change task dispatched from a plain folder works in that folder. If the
 * folder is committed as a git repository later, reopening the task must use
 * the worktree and branch flow instead of keeping the recorded non-git mode.
 */
export async function adoptGitTask(task) {
  if (!task || task.git !== false || task.mode === 'report' || task.worktree) return task
  if (typeof task.id !== 'string' || typeof task.projectRoot !== 'string' || !task.projectRoot) return task
  const facts = readGitFacts(task.projectRoot)
  if (!facts || resolve(facts.top) !== resolve(task.projectRoot)) return task
  const updated = await updateTask(task.id, current => {
    if (current.git !== false || current.mode === 'report' || current.worktree) return {}
    return { git: undefined, baseBranch: facts.branch, baseCommit: facts.head }
  })
  adopted.add(task.id)
  initLanding(updated)
  return updated
}
