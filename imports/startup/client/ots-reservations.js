const STORAGE_PREFIX = 'qrl-wallet-signed-ots:'

export const nextOtsSuggestionAfterSigning = (currentEstimate, signedIndex, used) => {
  let nextKey = Number.isInteger(currentEstimate)
    ? Math.max(currentEstimate, signedIndex + 1) : signedIndex + 1
  while (used[nextKey] === 1) {
    nextKey += 1
  }
  return nextKey
}

export default function createOtsReservationStore(getStorage, getLocks) {
  const cached = new Map()

  const read = (address, strict = false) => {
    let stored = []
    try {
      const value = getStorage().getItem(`${STORAGE_PREFIX}${address}`)
      stored = value === null ? [] : JSON.parse(value)
      if (!Array.isArray(stored) || !stored.every(
        index => Number.isSafeInteger(index) && index >= 0
      )) {
        throw new Error('Invalid local OTS record')
      }
    } catch (error) {
      if (strict) throw error
      stored = []
    }

    const merged = new Set([...(cached.get(address) || []), ...stored])
    cached.set(address, merged)
    return merged
  }

  const reserve = async (address, index, nodeUsed) => {
    if (!address || !Number.isSafeInteger(index) || index < 0) {
      throw new Error('Invalid OTS reservation')
    }
    const locks = getLocks()
    if (!locks || typeof locks.request !== 'function') {
      throw new Error('Cross-window OTS locking is unavailable')
    }

    return locks.request(`${STORAGE_PREFIX}${address}`, async () => {
      const consumed = read(address, true)
      if (consumed.has(index) || nodeUsed()) return false
      consumed.add(index)
      getStorage().setItem(
        `${STORAGE_PREFIX}${address}`,
        JSON.stringify([...consumed].sort((a, b) => a - b))
      )
      return true
    })
  }

  return { read, reserve }
}
