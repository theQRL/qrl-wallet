const assert = require('node:assert/strict')
const test = require('node:test')
const jiti = require('jiti')(`${process.cwd()}/package.json`)

const { default: createOtsReservationStore, nextOtsSuggestionAfterSigning } =
  jiti('./imports/startup/client/ots-reservations.js')

function sharedStorage() {
  const data = new Map()
  return {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
  }
}

function sharedLocks() {
  const pending = new Map()
  return {
    request(name, callback) {
      const current = (pending.get(name) || Promise.resolve()).then(callback)
      pending.set(name, current.catch(() => {}))
      return current
    },
  }
}

test('two windows cannot reserve the same unconfirmed OTS index', async () => {
  const storage = sharedStorage()
  const locks = sharedLocks()
  const first = createOtsReservationStore(() => storage, () => locks)
  const second = createOtsReservationStore(() => storage, () => locks)

  first.read('Qaddress')
  second.read('Qaddress')
  const results = await Promise.all([
    first.reserve('Qaddress', 3, () => false),
    second.reserve('Qaddress', 3, () => false),
  ])
  assert.deepEqual(results, [true, false])
  assert.deepEqual([...first.read('Qaddress')], [3])
  assert.deepEqual([...second.read('Qaddress')], [3])

  assert.equal(await second.reserve('Qaddress', 4, () => false), true)
  assert.deepEqual([...first.read('Qaddress')].sort(), [3, 4])
  assert.equal(await first.reserve('Qaddress', 3, () => true), false)
  assert.equal(await first.reserve('Qaddress', 5, () => true), false)
  assert.equal(await first.reserve('Qaddress', 6, () => false), true)
  assert.deepEqual(JSON.parse(storage.getItem('qrl-wallet-signed-ots:Qaddress')), [3, 4, 6])
})

test('reservation fails closed when storage or cross-window locking is unavailable', async () => {
  const storage = sharedStorage()
  const withoutLocks = createOtsReservationStore(() => storage, () => undefined)
  await assert.rejects(withoutLocks.reserve('Qaddress', 0, () => false), /locking is unavailable/)

  const brokenStorage = {
    getItem: () => { throw new Error('Storage unavailable') },
    setItem: () => {},
  }
  const store = createOtsReservationStore(() => brokenStorage, () => sharedLocks())
  await assert.rejects(store.reserve('Qaddress', 0, () => false), /Storage unavailable/)
})

test('the next suggestion skips an out-of-order key already signed locally', () => {
  const used = { 9: 1 }
  assert.equal(nextOtsSuggestionAfterSigning(7, 9, used), 10)
  used[7] = 1
  assert.equal(nextOtsSuggestionAfterSigning(7, 7, used), 8)
  used[8] = 1
  assert.equal(nextOtsSuggestionAfterSigning(8, 8, used), 10)
})
