import assert from 'node:assert/strict'
import test from 'node:test'

const { runRecordedDelivery } = await import('../src/delivery-runner.js')

const task = (extra = {}) => ({
  id: '6000000000000020',
  mode: 'merge',
  land: true,
  baseBranch: 'main',
  projectRoot: '/repo',
  deliveryIntent: 'merge',
  ...extra,
})

test('a recorded merge lands the reviewed merge branch into the base branch', async () => {
  const calls = []
  const result = await runRecordedDelivery({}, task(), undefined, {
    merge: async (record, target) => {
      calls.push([record.id, target])
      return { target }
    },
  })
  assert.deepEqual(calls, [['6000000000000020', 'main']])
  assert.deepEqual(result, { target: 'main' })
})

test('a recorded pull request is published instead of merged', async () => {
  const calls = []
  const result = await runRecordedDelivery({}, task({ deliveryIntent: 'pull-request' }), undefined, {
    merge: async () => { throw new Error('must not merge') },
    publishPullRequests: async record => {
      calls.push(record.id)
      return { status: 'awaiting-ci' }
    },
  })
  assert.deepEqual(calls, ['6000000000000020'])
  assert.deepEqual(result, { status: 'awaiting-ci' })
})

test('an unauthorized or unrecorded delivery does nothing', async () => {
  assert.equal(await runRecordedDelivery({}, task({ land: false }), undefined, { merge: async () => 'merged' }), undefined)
  assert.equal(await runRecordedDelivery({}, task({ deliveryIntent: undefined }), undefined, { merge: async () => 'merged' }), undefined)
  assert.equal(await runRecordedDelivery({}, task({ mode: 'change' }), undefined, { merge: async () => 'merged' }), undefined)
})
