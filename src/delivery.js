// Delivery eligibility lives here and nowhere else. A Task in a deliverable
// status is ready now; a repairable status becomes ready once a delivery action
// settles it, because the approved review still covers the current HEAD. The
// panel's merge/publish buttons and actions, the merge worker's landing and
// pull-request delivery, and the shell landing guard all read these definitions.
export const DELIVERABLE_STATUSES = ['awaiting-merge', 'awaiting-ci']
export const REPAIRABLE_STATUSES = ['review-required', 'delivery-blocked', 'failed', 'ready']

// Stored statuses inside the delivery pipeline. Only these may display as
// merged when the reviewed HEAD reached the base branch; failures keep display
// as failures.
export const DELIVERY_PHASE_STATUSES = [
  'review-required', 'awaiting-merge', 'awaiting-ci', 'merge-queued', 'publishing', 'merging', 'delivery-blocked',
]

// The one definition of "this HEAD is the commit the approved review names".
export function approvedReviewHead(review) {
  return review?.approved === true && typeof review.head === 'string' ? review.head : undefined
}

export function reviewedHead(task) {
  return approvedReviewHead(task?.review)
}

export function isReviewedHead(task, head) {
  return typeof head === 'string' && reviewedHead(task) === head
}

export function isDeliverableStatus(status, reviewed = false) {
  return DELIVERABLE_STATUSES.includes(status) ||
    (reviewed === true && REPAIRABLE_STATUSES.includes(status))
}

export function deliveryStatusReason(status) {
  return `The task is ${status}; only a task that finished its worker turn with an approved review can be delivered`
}

// Merge and publish share these preconditions. Publishing alone additionally
// needs an authenticated GitHub account and a remote that names a GitHub repo.
export async function deliverableHead(task, headOf) {
  const reviewHead = reviewedHead(task)
  if (!isDeliverableStatus(task.status, reviewHead !== undefined)) throw new Error('Only a task that finished its worker turn can be delivered')
  if (!task.worktree?.branch || !task.worktree.path) throw new Error('This task has no worker branch')
  if (!reviewHead) throw new Error('No reviewed local commit is ready for delivery')
  const head = await headOf(task)
  if (!isReviewedHead(task, head)) throw new Error('The worker branch no longer matches its reviewed commit')
  return head
}

export function assertStillDeliverable(task, head) {
  if (!isDeliverableStatus(task.status, true)) throw new Error('The task left its deliverable state during preparation')
  if (!isReviewedHead(task, head)) throw new Error('The review changed during delivery')
}
