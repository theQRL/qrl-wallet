const assert = require('node:assert/strict')
const test = require('node:test')
const jiti = require('jiti')(`${process.cwd()}/package.json`)

const { beginOtsConfirmation, otsConfirmationIsCurrent } = jiti(
  './imports/startup/client/ots-confirmation.js'
)

function session(initial) {
  const values = new Map(Object.entries(initial))
  const copy = value => JSON.parse(JSON.stringify(value))
  return {
    get: key => (values.has(key) ? copy(values.get(key)) : undefined),
    set: (key, value) => values.set(key, copy(value)),
  }
}

test('cancellation or replacement invalidates an operation while its OTS key stays reserved', () => {
  const confirmation = { otsKey: '3', fee: 1000000 }
  const transaction = { hash: 'original' }
  const state = session({ confirmation, response: transaction })

  const first = beginOtsConfirmation(state, 'confirmation', 'response')
  assert.equal(first.otsKey, 3)
  assert.deepEqual(first.transaction, transaction)
  assert.equal(otsConfirmationIsCurrent(state, first), true)

  state.set('confirmation', '')
  state.set('response', '')
  assert.equal(otsConfirmationIsCurrent(state, first), false)

  state.set('confirmation', confirmation)
  state.set('response', transaction)
  assert.equal(otsConfirmationIsCurrent(state, first), false)

  const second = beginOtsConfirmation(state, 'confirmation', 'response')
  assert.equal(otsConfirmationIsCurrent(state, second), true)
  assert.equal(otsConfirmationIsCurrent(state, first), false)
})

test('a later send, changed index or missing response invalidates the pending operation', () => {
  const state = session({ confirmation: { otsKey: 0 }, response: { hash: 'original' } })
  const first = beginOtsConfirmation(state, 'confirmation', 'response')
  assert.equal(first.otsKey, 0)
  const second = beginOtsConfirmation(state, 'confirmation', 'response')
  assert.equal(otsConfirmationIsCurrent(state, first), false)
  assert.equal(otsConfirmationIsCurrent(state, second), true)
  state.set('confirmation', { otsKey: 1, otsSigningOperationId: second.id })
  assert.equal(otsConfirmationIsCurrent(state, second), false)
  state.set('confirmation', { otsKey: 0, otsSigningOperationId: second.id })
  state.set('response', '')
  assert.equal(otsConfirmationIsCurrent(state, second), false)
})

test('a replaced transaction response invalidates the checked operation', () => {
  const state = session({ confirmation: { otsKey: 3 }, response: { vote: { unvote: false } } })
  const operation = beginOtsConfirmation(state, 'confirmation', 'response')
  state.set('response', { vote: { unvote: true } })
  assert.equal(otsConfirmationIsCurrent(state, operation), false)
  assert.deepEqual(operation.transaction, { vote: { unvote: false } })
})

test('missing OTS index cannot start a signing operation', () => {
  for (const otsKey of [null, undefined, '']) {
    const state = session({ confirmation: { otsKey }, response: { hash: 'original' } })
    assert.equal(beginOtsConfirmation(state, 'confirmation', 'response'), null)
  }
})
