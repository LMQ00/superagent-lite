import { updateTask } from './task-store.js'
import { mergeWorkerBranch } from './merge.js'
import { publishPullRequests } from './pull-request.js'

// The worker records what to do; the plugin performs it only after the review
// flow passes and the worker turn ends. A merge lands the reviewed merge branch
// into the base branch; a pull request pushes each target branch and opens one
// pull request per branch in the recorded repository.
export async function runRecordedDelivery(ctx, task, signal, dependencies = {}) {
  if (!task || task.mode !== 'merge' || task.land !== true) return undefined
  if (task.deliveryIntent === 'merge') {
    const merge = dependencies.merge ?? ((task, target, signal) =>
      mergeWorkerBranch(ctx, task, target, signal, dependencies.update ?? updateTask))
    return merge(task, task.baseBranch, signal)
  }
  if (task.deliveryIntent === 'pull-request') {
    const publish = dependencies.publishPullRequests ?? ((task, signal) => publishPullRequests(ctx, task, signal))
    return publish(task, signal)
  }
  return undefined
}
