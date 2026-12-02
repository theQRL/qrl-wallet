export function toHexString(value) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value.startsWith('0x') ? value.slice(2) : value
  try {
    return Buffer.from(value).toString('hex')
  } catch (err) {
    return ''
  }
}

function getSubmissionError(code, description) {
  const submitted = code === 'SUBMITTED' || code === 3 || code === '3'
  if (!submitted) {
    const status = code === undefined || code === null ? 'missing status' : String(code)
    return description
      ? `Node rejected transaction (${status}): ${description}`
      : `Node rejected transaction (${status})`
  }

  if (description && description.toLowerCase() !== 'no error') {
    return `Node rejected transaction: ${description}`
  }
  return null
}

export function getPushTransactionError(response, expectedHash) {
  if (!response || typeof response !== 'object') {
    return 'Empty pushTransaction response'
  }

  const code = response.error_code === undefined
    ? response.errorCode
    : response.error_code
  const description = String(
    response.error_description || response.errorDescription || ''
  ).trim()
  const submissionError = getSubmissionError(code, description)
  if (submissionError) return submissionError

  const txHash = toHexString(response.tx_hash)
  if (!txHash) return 'Missing tx hash in pushTransaction response'

  if (expectedHash && txHash.toLowerCase() !== toHexString(expectedHash).toLowerCase()) {
    return 'Node returned a different transaction hash'
  }

  return null
}
