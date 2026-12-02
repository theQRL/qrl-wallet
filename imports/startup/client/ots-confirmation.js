let nextOperationId = 0

export function beginOtsConfirmation(session, confirmationKey, responseKey) {
  const confirmation = session.get(confirmationKey)
  const transaction = session.get(responseKey)
  const rawOtsKey = confirmation && confirmation.otsKey
  const otsKey = Number(rawOtsKey)
  if (!confirmation || !transaction || rawOtsKey === null || rawOtsKey === undefined
      || rawOtsKey === '' || !Number.isSafeInteger(otsKey) || otsKey < 0) {
    return null
  }

  nextOperationId += 1
  const id = nextOperationId
  const responseSnapshot = JSON.stringify(transaction)
  session.set(confirmationKey, { ...confirmation, otsSigningOperationId: id })
  return { confirmationKey, responseKey, transaction, otsKey, id, responseSnapshot }
}

export function otsConfirmationIsCurrent(session, operation) {
  if (!operation) return false
  const confirmation = session.get(operation.confirmationKey)
  const response = session.get(operation.responseKey)
  return Boolean(confirmation && response
    && confirmation.otsSigningOperationId === operation.id
    && Number(confirmation.otsKey) === operation.otsKey
    && JSON.stringify(response) === operation.responseSnapshot)
}
