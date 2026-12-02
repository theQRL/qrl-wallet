const MAX_UINT64 = (1n << 64n) - 1n

export default function uint64ToBigEndianBytes(input, bufferResponse = false) {
  if ((typeof input === 'number' && (!Number.isSafeInteger(input) || input < 0))
      || (typeof input === 'string' && !/^\d+$/.test(input))
      || !['number', 'string', 'bigint'].includes(typeof input)) {
    throw new RangeError('Value must be an unsigned integer with exact precision')
  }

  let value = BigInt(input)
  if (value < 0n || value > MAX_UINT64) {
    throw new RangeError('Value exceeds uint64 range')
  }

  const bytes = new Uint8Array(8)
  for (let index = 7; index >= 0; index -= 1) {
    bytes[index] = Number(value & 255n)
    value >>= 8n
  }
  return bufferResponse ? Buffer.from(bytes) : bytes
}
