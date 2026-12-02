const assert = require('node:assert/strict')
const test = require('node:test')
const jiti = require('jiti')(`${process.cwd()}/package.json`)

const { getPushTransactionError } = jiti('./imports/startup/server/push-transaction-response.js')
const expectedHash = Buffer.alloc(32, 0xab)

test('accepts only a submitted response with the signed transaction hash', () => {
  assert.equal(getPushTransactionError({
    error_code: 'SUBMITTED',
    error_description: 'No Error',
    tx_hash: expectedHash,
  }, expectedHash), null)
  assert.equal(getPushTransactionError({
    error_code: 3,
    tx_hash: expectedHash,
  }, expectedHash), null)
})

test('reports node rejection and malformed relay acknowledgements', () => {
  assert.match(getPushTransactionError({
    error_code: 'VALIDATION_FAILED',
    error_description: 'Vote is no longer valid',
    tx_hash: Buffer.alloc(0),
  }, expectedHash), /Vote is no longer valid/)
  assert.match(getPushTransactionError({
    error_code: 'UNKNOWN',
    tx_hash: expectedHash,
  }, expectedHash), /UNKNOWN/)
  assert.match(getPushTransactionError({
    error_code: 'SUBMITTED',
    tx_hash: Buffer.alloc(0),
  }, expectedHash), /Missing tx hash/)
  assert.match(getPushTransactionError({
    error_code: 'SUBMITTED',
    tx_hash: Buffer.alloc(32, 0xcd),
  }, expectedHash), /different transaction hash/)
})
