const assert = require('node:assert/strict')
const test = require('node:test')
const jiti = require('jiti')(`${process.cwd()}/package.json`)

const uint64ToBigEndianBytes = jiti('./imports/startup/client/uint64-bytes.js').default

test('encodes safe numbers and exact large decimal strings as eight big-endian bytes', () => {
  assert.deepEqual([...uint64ToBigEndianBytes(0)], Array(8).fill(0))
  assert.deepEqual([...uint64ToBigEndianBytes(256)], [0, 0, 0, 0, 0, 0, 1, 0])
  assert.deepEqual([...uint64ToBigEndianBytes('9007199254740993')], [0, 32, 0, 0, 0, 0, 0, 1])
  assert.deepEqual([...uint64ToBigEndianBytes('18446744073709551615')], Array(8).fill(255))
  assert.ok(Buffer.isBuffer(uint64ToBigEndianBytes('9007199254740993', true)))
  assert.equal(uint64ToBigEndianBytes('9007199254740993', true).toString('hex'), '0020000000000001')
})

test('rejects values that cannot be represented exactly as uint64', () => {
  for (const value of [-1, 1.5, Number.MAX_SAFE_INTEGER + 2, '1.5', '1e3', '18446744073709551616', null]) {
    assert.throws(() => uint64ToBigEndianBytes(value), RangeError)
  }
})
