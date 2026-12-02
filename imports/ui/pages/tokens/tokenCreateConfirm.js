import { FlowRouter } from 'meteor/ostrio:flow-router-extra'
/* eslint no-console:0 */

import './tokenCreateConfirm.html'
import helpers from '@theqrl/explorer-helpers'
import qrlNft from '@theqrl/nft-providers'
import _ from 'underscore'

let tokenCreationInFlight = false

function tokenCreationHashableBytes(tx) {
  let bytes = concatenateTypedArrays(
    Uint8Array,
    toBigendianUint64BytesUnsigned(tx.extended_transaction_unsigned.tx.fee),
    tx.extended_transaction_unsigned.tx.token.symbol,
    tx.extended_transaction_unsigned.tx.token.name,
    tx.extended_transaction_unsigned.tx.token.owner,
    toBigendianUint64BytesUnsigned(tx.extended_transaction_unsigned.tx.token.decimals)
  )

  const initialBalances = tx.extended_transaction_unsigned.tx.token.initial_balances
  for (let i = 0; i < initialBalances.length; i += 1) {
    bytes = concatenateTypedArrays(
      Uint8Array,
      bytes,
      initialBalances[i].address,
      toBigendianUint64BytesUnsigned(initialBalances[i].amount)
    )
  }
  return toUint8Vector(bytes)
}

function signTokenCreation(tx, otsKey) {
  const unsignedTx = tx.extended_transaction_unsigned.tx
  XMSS_OBJECT.setIndex(otsKey)
  const shaSum = QRLLIB.sha2_256(tokenCreationHashableBytes(tx))
  unsignedTx.signature = binaryToBytes(XMSS_OBJECT.sign(shaSum))

  const txnHashConcat = concatenateTypedArrays(
    Uint8Array,
    binaryToBytes(shaSum),
    unsignedTx.signature,
    hexToBytes(XMSS_OBJECT.getPK())
  )
  const txnHash = QRLLIB.bin2hstr(QRLLIB.sha2_256(toUint8Vector(txnHashConcat)))
  unsignedTx.transaction_hash = hexToBytes(txnHash)
  return txnHash
}

async function confirmTokenCreation() {
  const operation = beginOtsSigningOperation('tokenCreationConfirmation', 'tokenCreationConfirmationResponse')
  if (!operation) {
    tokenCreationInFlight = false
    $('#relaying').hide()
    return
  }
  const { transaction: tx, otsKey } = operation

  // Re-check reuse at the point of signing, not only at generate time: the
  // user may have sat on this screen while that index was consumed
  // elsewhere. Once the key signs, reuse discloses it.
  if (!otsSigningOperationStillCurrent(operation)) {
    tokenCreationInFlight = false
    $('#relaying').hide()
    return
  }
  if (await otsKeyReuseBlocksSigning(otsKey)) {
    tokenCreationInFlight = false
    $('#relaying').hide()
    return
  }
  if (!otsSigningOperationStillCurrent(operation)) {
    tokenCreationInFlight = false
    $('#relaying').hide()
    return
  }

  let txnHash
  try {
    txnHash = signTokenCreation(tx, otsKey)
    tx.network = selectedNetwork()
  } catch (error) {
    tokenCreationInFlight = false
    $('#relaying').hide()
    $('#tokenCreationConfirmation').hide()
    Session.set('transactionFailed', 'Token creation could not be completed before relay. The selected OTS key remains reserved; check your OTS record before trying again.')
    $('#transactionFailed').show()
    advanceSeedOtsAfterRelayFailure('tokenCreationConfirmation')
    return
  }

  console.log('Txn Hash: ', txnHash)

  wrapMeteorCall('confirmTokenCreation', tx, (err, res) => {
    tokenCreationInFlight = false
    if (err || !res || res.error) {
      $('#tokenCreationConfirmation').hide()
      $('#transactionFailed').show()

      const errorMessage = (res && res.error)
        || (err && (err.reason || err.message))
        || 'Failed to relay transaction'
      Session.set('transactionFailed', errorMessage)
      advanceSeedOtsAfterRelayFailure('tokenCreationConfirmation')
    } else {
      Session.set('transactionHash', txnHash)
      Session.set('transactionSignature', res.response.signature)
      Session.set('transactionRelayedThrough', res.relayed)

      // Send to result page.
      const params = { }
      const path = FlowRouter.path('/tokens/create/result', params)
      FlowRouter.go(path)
    }
  })
}

function cancelTransaction() {
  tokenCreationInFlight = false
  Session.set('tokenCreationConfirmation', '')
  Session.set('tokenCreationConfirmationResponse', '')

  Session.set('transactionFailed', 'User requested cancellation')

  $('#tokenCreationConfirmation').hide()
  $('#transactionFailed').show()
}

Template.appTokenCreationConfirm.onRendered(() => {
  tokenCreationInFlight = false
  window.walletUi.initDropdowns('select')
})

Template.appTokenCreationConfirm.events({
  'click #confirmToken': () => {
    if (tokenCreationInFlight) return
    tokenCreationInFlight = true
    $('#relaying').show()
    setTimeout(() => { confirmTokenCreation() }, 200)
  },
  'click #cancelToken': () => {
    cancelTransaction()
  },
})

Template.appTokenCreationConfirm.helpers({
  verifiedProvider() {
    const details = Session.get('tokenCreationConfirmationResponse')
    const nftBytes = Buffer.concat([
      Buffer.from(details.extended_transaction_unsigned.tx.token.symbol),
      Buffer.from(details.extended_transaction_unsigned.tx.token.name),
    ])
    const idBytes = Buffer.from(nftBytes.slice(4, 8))
    const id = Buffer.from(idBytes).toString('hex')
    const from = `Q${Buffer.from(details.extended_transaction_unsigned.addr_from).toString('hex')}`
    let known = false
    _.each(qrlNft.providers, (provider) => {
      if (provider.id === `0x${id}`) {
        _.each(provider.addresses, (address) => {
          if (address === from) {
            known = true
          }
        })
      }
    })
    return known
  },
  detailsNFT() {
    const details = Session.get('tokenCreationConfirmationResponse')
    const nftBytes = Buffer.concat([
      Buffer.from(details.extended_transaction_unsigned.tx.token.symbol),
      Buffer.from(details.extended_transaction_unsigned.tx.token.name),
    ])
    const idBytes = Buffer.from(nftBytes.slice(4, 8))
    const cryptoHashBytes = Buffer.from(nftBytes.slice(8, 40))
    const id = Buffer.from(idBytes).toString('hex')
    let name = ''
    _.each(qrlNft.providers, (provider) => {
      if (provider.id === `0x${id}`) {
        name = provider.name
      }
    })
    return {
      name,
      id,
      hash: Buffer.from(cryptoHashBytes).toString('hex'),
    }
  },
  isNFT() {
    const details = Session.get('tokenCreationConfirmationResponse')
    console.log(details)
    const symbolTest = Buffer.from(
      details.extended_transaction_unsigned.tx.token.symbol
    ).toString('hex')
    if (symbolTest.slice(0, 8) === '00ff00ff') {
      return true
    }
    return false
  },
  bech32() {
    if (LocalStore.get('addressFormat') === 'bech32') {
      return true
    }
    return false
  },
  tokenCreationConfirmation() {
    const confirmation = Session.get('tokenCreationConfirmation')
    return confirmation
  },
  transactionFailed() {
    const failed = Session.get('transactionFailed')
    return failed
  },
  tokenHolders() {
    const tokenHoldersRaw = Session.get('tokenCreationConfirmation').initialBalances
    const tokenDecimals = Session.get('tokenCreationConfirmation').decimals
    const tokenHolders = []

    for (let i = 0; i < tokenHoldersRaw.length; i += 1) {
      const thisHolder = {
        address_hex: helpers.rawAddressToHexAddress(tokenHoldersRaw[i].address),
        address_b32: helpers.rawAddressToB32Address(tokenHoldersRaw[i].address),
        amount: tokenHoldersRaw[i].amount / Math.pow(10, tokenDecimals) // eslint-disable-line
      }
      tokenHolders.push(thisHolder)
    }

    return tokenHolders
  },
  nodeExplorerUrl() {
    if ((Session.get('nodeExplorerUrl') === '') || (Session.get('nodeExplorerUrl') === null)) {
      return DEFAULT_NETWORKS[0].explorerUrl
    }
    return Session.get('nodeExplorerUrl')
  },
})
