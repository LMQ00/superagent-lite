import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DELIVERABLE_STATUSES, DELIVERY_PHASE_STATUSES, REPAIRABLE_STATUSES,
  approvedReviewHead, deliveryStatusReason, isDeliverableStatus, isReviewedHead, reviewedHead,
} from '../src/delivery.js'

const full = 'a'.repeat(40)
const other = 'b'.repeat(40)

test('delivery statuses have one classification: deliverable, repairable, or neither', () => {
  assert.deepEqual(DELIVERABLE_STATUSES, ['awaiting-merge', 'awaiting-ci'])
  assert.deepEqual(REPAIRABLE_STATUSES, ['review-required', 'delivery-blocked', 'failed', 'ready'])
  for (const status of DELIVERABLE_STATUSES) {
    assert.equal(isDeliverableStatus(status), true, status)
    assert.equal(isDeliverableStatus(status, true), true, status)
  }
  for (const status of REPAIRABLE_STATUSES) {
    assert.equal(isDeliverableStatus(status), false, status)
    assert.equal(isDeliverableStatus(status, true), true, status)
  }
  for (const status of ['completed', 'canceled', 'cancelled', 'running', 'resuming', 'merged', 'merge-conflict', undefined]) {
    assert.equal(isDeliverableStatus(status), false, status)
    assert.equal(isDeliverableStatus(status, true), false, status)
  }
  for (const status of DELIVERABLE_STATUSES) assert.ok(DELIVERY_PHASE_STATUSES.includes(status), status)
})

test('an approved review names one exact full commit', () => {
  const task = { review: { head: full, approved: true, reviewerSessionId: 'reviewer' } }
  assert.equal(reviewedHead(task), full)
  assert.equal(approvedReviewHead(task.review), full)
  assert.equal(isReviewedHead(task, full), true)
  assert.equal(isReviewedHead(task, other), false)
  assert.equal(isReviewedHead(task, full.slice(0, 7)), false)
  assert.equal(isReviewedHead(task, undefined), false)
  assert.equal(reviewedHead({ review: { head: full, approved: false } }), undefined)
  assert.equal(reviewedHead({ review: { head: 42, approved: true } }), undefined)
  assert.equal(reviewedHead({}), undefined)
  assert.match(deliveryStatusReason('cancelled'), /^The task is cancelled; only a task that finished/)
})
