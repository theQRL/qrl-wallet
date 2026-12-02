/* eslint no-console:0 */
/* eslint no-global-assign: 0 */
/* eslint max-len: 0 */
/* eslint no-unused-vars: 0 */
import _ from 'underscore'
import qrlNft from '@theqrl/nft-providers'
import aes256 from 'aes256'
import qrlAddressValdidator from '@theqrl/validate-qrl-address'
import helpers, { tokens } from '@theqrl/explorer-helpers'
import BetterStorage from 'meteor-better-storage'
import Qrl from '@theqrl/hw-app-qrl'
import TransportWebUSB from '@ledgerhq/hw-transport-webusb'
import { BigNumber } from 'bignumber.js'
import createOtsReservationStore, { nextOtsSuggestionAfterSigning } from './ots-reservations'
import { beginOtsConfirmation, otsConfirmationIsCurrent } from './ots-confirmation'
import uint64ToBigEndianBytes from './uint64-bytes'

const LEDGER_OTS_RECHECK_INTERVAL_MS = 3000
let ledgerOtsRecheckInterval = null
const localOtsReservations = createOtsReservationStore(
  () => localStorage,
  () => navigator.locks
)
const getLocallyConsumedOts = address => localOtsReservations.read(address)

beginOtsSigningOperation = (confirmationKey, responseKey) => beginOtsConfirmation(
  Session, confirmationKey, responseKey
)
otsSigningOperationStillCurrent = operation => otsConfirmationIsCurrent(Session, operation)

const getLedgerResponseCode = (ledgerState) => {
  const responseCode = parseInt((ledgerState && ledgerState.return_code), 10)
  return Number.isInteger(responseCode) ? responseCode : 0
}

const ledgerStateHasUsableOts = (ledgerState) => {
  if (!ledgerState) {
    return false
  }
  const responseCode = getLedgerResponseCode(ledgerState)
  if (responseCode !== 0) {
    return false
  }
  const currentIndex = parseInt(ledgerState.xmss_index, 10)
  if (!Number.isInteger(currentIndex) || currentIndex < 0) {
    return false
  }
  const appState = parseInt(ledgerState.state, 10)
  if (Number.isInteger(appState) && appState !== 2) {
    return false
  }
  return true
}

const ledgerStateNeedsUnlock = (ledgerState) => {
  const responseCode = getLedgerResponseCode(ledgerState)
  if (responseCode === 26628 || responseCode === 28160 || responseCode === 28161) {
    return true
  }
  const errorMessage = String(
    (ledgerState && ledgerState.error_message) || ''
  ).toLowerCase()
  return (
    errorMessage.includes('lock')
    || errorMessage.includes('conditions of use not satisfied')
    || errorMessage.includes('app does not seem to be open')
  )
}

const stopLedgerOtsRecheck = () => {
  if (ledgerOtsRecheckInterval !== null) {
    Meteor.clearInterval(ledgerOtsRecheckInterval)
    ledgerOtsRecheckInterval = null
  }
  Session.set('ledgerOtsAwaitingUnlock', false)
}

const setLedgerOtsSessions = (walletAddress, xmssIndex) => {
  const parsedIndex = parseInt(xmssIndex, 10)
  if (!Number.isInteger(parsedIndex) || parsedIndex < 0) {
    return false
  }

  let totalSignatures = 0
  try {
    const validationResult = qrlAddressValdidator.hexString(walletAddress)
    totalSignatures = parseInt(validationResult.sig.number, 10)
  } catch (error) {
    totalSignatures = 0
  }

  Session.set('otsKeyEstimate', parsedIndex)
  Session.set(
    'otsKeysRemaining',
    Math.max(0, totalSignatures - parsedIndex)
  )
  // Ledger tracks consumed signatures internally and only exposes current index.
  Session.set('otsBitfield', {})

  const walletStatus = Session.get('walletStatus') || {}
  if (walletStatus.walletType === 'ledger') {
    Session.set(
      'walletStatus',
      Object.assign({}, walletStatus, { xmss_index: parsedIndex })
    )
  }
  return true
}

const requestLedgerState = (callback) => {
  if (isElectrified()) {
    Meteor.call('ledgerGetState', [], (err, data) => {
      callback(err, data)
    })
    return
  }

  createTransport()
    .then((ledgerTransport) => ledgerTransport.get_state())
    .then((data) => callback(null, data))
    .catch((error) => callback(error, null))
}

const scheduleLedgerOtsRecheck = (walletAddress) => {
  Session.set('ledgerOtsAwaitingUnlock', true)
  if (ledgerOtsRecheckInterval !== null) {
    return
  }
  ledgerOtsRecheckInterval = Meteor.setInterval(() => {
    requestLedgerState((err, data) => {
      if (err || !ledgerStateHasUsableOts(data)) {
        return
      }
      if (setLedgerOtsSessions(walletAddress, data.xmss_index)) {
        stopLedgerOtsRecheck()
        updateBalanceField()
      }
    })
  }, LEDGER_OTS_RECHECK_INTERVAL_MS)
}

export function ledgerReturnedError(e) {
  let r = false
  try {
    if (e instanceof DOMException) {
      // DOMException will be thrown if WebUSB device is unplugged during Ledger UI event
      r = true
    }
  } catch (err) {
    r = false
  }
  try {
    if (
      e.name === 'TransportStatusError'
      || e instanceof TransportStatusError
      || e.name === 'TransportOpenUserCancelled'
    ) {
      r = true
    }
  } catch (err) {
    r = false
  }
  return r
}

export async function createTransport() {
  let transport = null
  transport = await TransportWebUSB.create()
  console.log('USING WEBUSB')
  const qrl = await new Qrl(transport)
  return qrl
}

// Client side function to detmine if running within Electron
export function isElectrified() {
  const userAgent = navigator.userAgent.toLowerCase()
  if (userAgent.indexOf(' electron/') > -1) {
    return true
  }
  return false
}

// Whether the server permits custom nodes. Set by the server from its private
// allowCustomNodes / lockCustomEndpoints settings; display only, as the server
// refuses custom endpoints itself.
export function customNodesEnabled() {
  return Meteor.settings.public.customNodesEnabled === true
}

// Returns the selected node
selectedNetwork = () => {
  const selectedNetwork = document.getElementById('network').value
  return selectedNetwork
}

// BECH32 Address is built from the extended PK
// bech32(descr + sha2(ePK))
pkRawToB32Address = (pkRaw) => {
  const rawDescriptor = Uint8Array.from([
    pkRaw.get(0),
    pkRaw.get(1),
    pkRaw.get(2),
  ])
  const ePkHash = binaryToBytes(QRLLIB.sha2_256(pkRaw)) // Uint8Vector -> Uint8Array conversion
  const descriptorAndHash = concatenateTypedArrays(
    Uint8Array,
    rawDescriptor,
    ePkHash
  )
  return helpers.b32Encode(descriptorAndHash)
}

// wrapper to decide if addresses should be converted to BECH32 for display
hexOrB32 = (hexAddress) => {
  if (LocalStore.get('addressFormat') === 'bech32') {
    return helpers.hexAddressToB32Address(hexAddress)
  }
  return hexAddress
}

// wrapper to decide if addresses should be converted to BECH32 for display
rawToHexOrB32 = (rawAddress) => {
  if (LocalStore.get('addressFormat') === 'bech32') {
    return helpers.rawAddressToB32Address(rawAddress)
  }
  return helpers.rawAddressToHexAddress(rawAddress)
}

// A Template helper cannot access the helpers for some reason, so this has to stay in qrl-wallet
anyAddressToRawAddress = (address) => {
  if (address[0] === 'q') {
    return helpers.b32AddressToRawAddress(address)
  }
  return helpers.hexAddressToRawAddress(address)
}

// Gets mnemonic phrase from wallet file
getMnemonicOfFirstAddress = (walletObject, passphrase) => {
  function handleVersion1() {
    let mnemonic = ''
    if (walletObject.encrypted === true) {
      mnemonic = aes256.decrypt(passphrase, walletObject.addresses[0].mnemonic)
    } else {
      mnemonic = walletObject.addresses[0].mnemonic // eslint-disable-line
    }
    return mnemonic
  }
  function handleVersion0() {
    let mnemonic = ''
    if (walletObject[0].encrypted === true) {
      mnemonic = aes256.decrypt(passphrase, walletObject[0].mnemonic)
    } else {
      mnemonic = walletObject[0].mnemonic // eslint-disable-line
    }
    return mnemonic
  }
  if (walletObject.version === 1) {
    return handleVersion1()
  }
  return handleVersion0()
}

// Fetchs XMSS details from the global XMSS_OBJECT variable or saved ledger values
getXMSSDetails = () => {
  const walletStatus = Session.get('walletStatus') || {}

  let xmssDetail

  if (walletStatus.walletType === 'ledger' && walletStatus.address && walletStatus.pubkey) {
    const thisAddress = walletStatus.address
    const thisPk = walletStatus.pubkey
    const thisAddressB32 = pkRawToB32Address(QRLLIB.hstr2bin(thisPk))
    const thisHashFunction = QRLLIB.getHashFunction(thisAddress)
    const thisSignatureType = QRLLIB.getSignatureType(thisAddress)
    const thisHeight = QRLLIB.getHeight(thisAddress)
    const thisHexSeed = null
    const thisMnemonic = null

    xmssDetail = {
      address: thisAddress,
      addressB32: thisAddressB32,
      pk: thisPk,
      hexseed: thisHexSeed,
      mnemonic: thisMnemonic,
      height: thisHeight,
      hashFunction: thisHashFunction,
      signatureType: thisSignatureType,
      index: walletStatus.xmss_index,
      walletType: 'ledger',
    }
  } else if (XMSS_OBJECT) {
    const thisAddress = XMSS_OBJECT.getAddress()
    const thisPk = XMSS_OBJECT.getPK()
    const thisPkRaw = XMSS_OBJECT.getPKRaw()
    const thisAddressB32 = pkRawToB32Address(thisPkRaw)
    const thisHashFunction = QRLLIB.getHashFunction(thisAddress)
    const thisSignatureType = QRLLIB.getSignatureType(thisAddress)
    const thisHeight = XMSS_OBJECT.getHeight()
    const thisHexSeed = XMSS_OBJECT.getHexSeed()
    const thisMnemonic = XMSS_OBJECT.getMnemonic()

    xmssDetail = {
      address: thisAddress,
      addressB32: thisAddressB32,
      pk: thisPk,
      hexseed: thisHexSeed,
      mnemonic: thisMnemonic,
      height: thisHeight,
      hashFunction: thisHashFunction,
      signatureType: thisSignatureType,
      index: 0,
      walletType: 'seed',
    }
  } else {
    const generatedWalletDetails = Session.get('generatedWalletDetails') || {}
    xmssDetail = {
      address: generatedWalletDetails.address || '',
      addressB32: generatedWalletDetails.addressB32 || '',
      pk: generatedWalletDetails.pk || '',
      hexseed: generatedWalletDetails.hexseed || '',
      mnemonic: generatedWalletDetails.mnemonic || '',
      height: generatedWalletDetails.height || 0,
      hashFunction: generatedWalletDetails.hashFunction || 0,
      signatureType: generatedWalletDetails.signatureType || 0,
      index: Number.isInteger(generatedWalletDetails.index) ? generatedWalletDetails.index : 0,
      walletType: generatedWalletDetails.walletType || 'seed',
    }
  }

  return xmssDetail
}

markLocalOtsKeyAsConsumed = (otsKey) => {
  const parsedOtsKey = parseInt(otsKey, 10)
  if (!Number.isInteger(parsedOtsKey) || parsedOtsKey < 0) {
    return
  }

  const updatedOtsBitfield = Object.assign({}, Session.get('otsBitfield') || {})
  const wasAlreadyConsumed = updatedOtsBitfield[parsedOtsKey] === 1
  updatedOtsBitfield[parsedOtsKey] = 1
  Session.set('otsBitfield', updatedOtsBitfield)

  const currentEstimate = parseInt(Session.get('otsKeyEstimate'), 10)
  const nextKey = nextOtsSuggestionAfterSigning(
    currentEstimate, parsedOtsKey, updatedOtsBitfield
  )
  Session.set('otsKeyEstimate', nextKey)

  const currentRemaining = parseInt(Session.get('otsKeysRemaining'), 10)
  if (Number.isInteger(currentRemaining) && !wasAlreadyConsumed) {
    Session.set('otsKeysRemaining', Math.max(0, currentRemaining - 1))
  }

  const otsInput = document.getElementById('otsKey')
  if (otsInput) {
    otsInput.value = nextKey
  }
}

advanceSeedOtsAfterRelayFailure = (confirmationSessionKey) => {
  const xmssDetails = getXMSSDetails() || {}
  if (xmssDetails.walletType !== 'seed') {
    return
  }

  const confirmation = Session.get(confirmationSessionKey) || {}
  const usedOtsKey = parseInt(confirmation.otsKey, 10)
  if (!Number.isInteger(usedOtsKey) || usedOtsKey < 0) {
    return
  }

  markLocalOtsKeyAsConsumed(usedOtsKey)
  Session.set(
    confirmationSessionKey,
    Object.assign({}, confirmation, { otsKey: Session.get('otsKeyEstimate') })
  )
}

// Check if a wallet is deprecated
isWalletFileDeprecated = (wallet) => {
  // There are three characteristics that describe a deprecated encrypted wallet file
  // 1: The encrypted field is true and;
  // 2: The addressB32 field is unencrypted and;
  // 3: The pk field is unencrypted.
  // Whilst neither of these fields risk funds being lost, they do reveal a users public
  // address if their wallet file is stolen. This is a privacy concern.
  // We can determine if they are unencrypted by checking their lengths.
  // If addressB32 field is 64 characters in length, and pk field is 134 characters in length.
  if (
    typeof wallet[0].encrypted !== 'undefined'
    && typeof wallet[0].addressB32 !== 'undefined'
    && typeof wallet[0].pk !== 'undefined'
  ) {
    if (
      wallet[0].encrypted === true
      && wallet[0].addressB32.length === 64
      && wallet[0].pk.length === 134
    ) {
      return true
    }
  }
  return false
}

resetWalletStatus = () => {
  stopLedgerOtsRecheck()
  XMSS_OBJECT = null
  const status = {}
  status.colour = 'red'
  status.string = 'No wallet has been opened.'
  status.address = ''
  status.pubkey = ''
  status.xmss_index = 0
  status.walletType = ''
  status.unlocked = false
  status.menuHidden = 'display: none'
  status.menuHiddenInverse = ''
  Session.set('walletStatus', status)

  // reset any Sessions
  // TO DO: advise against this if transfer is pending?
  Session.set('txstatus', '')
  Session.set('txhash', {})
  Session.set('addressTransactions', {})
  Session.set('active', '')
  Session.set('fetchedTx', false)
  Session.set('transactionGenerationError', false)
  Session.set('transactionConfirmation', false)
  Session.set('transactionConfirmationAmount', false)
  Session.set('transactionConfirmationFee', false)
  Session.set('transactionConfirmationResponse', false)
  Session.set('transactionFailed', false)
  Session.set('transactionHash', false)
  Session.set('transactionSignature', false)
  Session.set('transactionRelayedThrough', false)
  Session.set('ledgerTransaction', '')
  Session.set('ledgerTransactionHash', '')
  Session.set('tokenTransferError', false)
  Session.set('tokenTransferConfirmation', false)
  Session.set('tokenTransferConfirmationDetails', false)
  Session.set('tokenTransferConfirmationResponse', false)
  Session.set('tokenTransferConfirmationAmount', false)
  Session.set('tokenSearch', [])
  Session.set('searchShown', false)
  Session.set('tokenList', [])
  Session.set('tokensHeld', [])
  Session.set('tokensHeldFiltered', [])
  Session.set('generatedWalletDetails', null)
}

passwordPolicyValid = (password) => {
  // If password length >=8, and password contains a digit and password contains a letter
  if (
    password.length >= 8
    && /\d/.test(password)
    && /[a-zA-Z]+/.test(password)
  ) {
    return true
  }
  return false
}

// Wait for QRLLIB to load before running specified callback function
waitForQRLLIB = (callBack) => {
  setTimeout(() => {
    // eslint-disable-line
    // Test the QRLLIB object has the str2bin function.
    // This is sufficient to tell us QRLLIB has loaded.
    if (typeof QRLLIB.str2bin === 'function') {
      callBack()
    } else {
      return waitForQRLLIB(callBack)
    }
  }, 50)
}

// Convert a string to bytes
stringToBytes = (convertMe) => {
  // Convert String to Binary First
  const thisBinary = QRLLIB.str2bin(convertMe)
  // Now convert to Bytes
  return binaryToBytes(thisBinary)
}

// Convert Binary object to Bytes
binaryToBytes = (convertMe) => {
  const thisBytes = new Uint8Array(convertMe.size())
  for (let i = 0; i < convertMe.size(); i += 1) {
    thisBytes[i] = convertMe.get(i)
  }
  return thisBytes
}

// Convert bytes to string
bytesToString = (buf) =>
  // eslint-disable-line
  String.fromCharCode.apply(null, new Uint8Array(buf))

// Convert bytes to hex
bytesToHex = (byteArray) =>
  // eslint-disable-line
  Array.from(byteArray, function (byte) {
    return ('00' + (byte & 0xff).toString(16)).slice(-2) // eslint-disable-line no-bitwise
  }).join('')

// Convert hex to bytes
hexToBytes = (hex) =>
  // eslint-disable-line
  Buffer.from(hex, 'hex')

// Returns an address ready to send to gRPC API
addressForAPI = (address) =>
  // eslint-disable-line
  Buffer.from(address.substring(1), 'hex')

// Create human readable QRL Address from API Binary response
binaryToQrlAddress = (binary) => {
  if (binary === null) {
    return null
  }
  return 'Q' + Buffer.from(binary).toString('hex')
}

// Take input and convert to unsigned uint64 bigendian bytes
toBigendianUint64BytesUnsigned = uint64ToBigEndianBytes

toUint8Vector = (arr) => {
  const vec = new QRLLIB.Uint8Vector()
  for (let i = 0; i < arr.length; i += 1) {
    vec.push_back(arr[i])
  }
  return vec
}

// Concatenates multiple typed arrays into one.
concatenateTypedArrays = (resultConstructor, ...arrays) => {
  let totalLength = 0
  for (const arr of arrays) {
    // eslint-disable-line
    totalLength += arr.length
  }
  const result = new resultConstructor(totalLength) // eslint-disable-line
  let offset = 0
  for (const arr of arrays) {
    // eslint-disable-line
    result.set(arr, offset)
    offset += arr.length
  }
  return result
}

// Count decimals in value
countDecimals = (value) => {
  if (Math.floor(value) === Number(value)) return 0
  return value.toString().split('.')[1].length || 0
}

// Check if users web browser supports Web Assemblies
supportedBrowser = () => {
  try {
    if (
      typeof WebAssembly === 'object'
      && typeof WebAssembly.instantiate === 'function'
    ) {
      const module = new WebAssembly.Module(
        Uint8Array.of(0x0, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00)
      ) // eslint-disable-line
      if (module instanceof WebAssembly.Module) {
        return new WebAssembly.Instance(module) instanceof WebAssembly.Instance
      }
    }
  } catch (e) {
    return false
  }
  return false
}

// Wrapper for Meteor.call
wrapMeteorCall = (method, request, callback) => {
  if (request && typeof request === 'object' && !Array.isArray(request)) {
    // Modify network to gRPC endpoint for custom/localhost settings
    if (request.network === 'localhost') {
      request.network = 'localhost:19009'
    }
    if (request.network === 'custom') {
      const customNodeGrpc = LocalStore.get('customNodeGrpc')
      request.network = (typeof customNodeGrpc === 'string') ? customNodeGrpc.trim() : ''
    }
  }

  Meteor.call(method, request, (err, res) => {
    callback(err, res)
  })
}

const otsParse = (response, totalSignatures) => {
  // Parse OTS Bitfield, and grab the lowest unused key
  let newOtsBitfield = {}
  let thisOtsBitfield = []
  if (response.ots_bitfield_by_page[0].ots_bitfield !== undefined) {
    thisOtsBitfield = response.ots_bitfield_by_page[0].ots_bitfield
  }
  thisOtsBitfield.forEach((item, index) => {
    const thisDecimal = new Uint8Array(item)[0]
    const thisBinary = decimalToBinary(thisDecimal).reverse()
    const startIndex = index * 8
    for (let i = 0; i < 8; i += 1) {
      const thisOtsIndex = startIndex + i
      // Add to parsed array unless we have reached the end of the signatures
      if (thisOtsIndex < totalSignatures) {
        newOtsBitfield[thisOtsIndex] = thisBinary[i]
      }
    }
  })
  // console.log('otslen', newOtsBitfield)
  if (newOtsBitfield.length > totalSignatures) {
    newOtsBitfield = newOtsBitfield.slice(0, totalSignatures + 1)
  }

  // Add in OTS fields to response
  const ots = {}
  ots.keys = newOtsBitfield
  ots.nextKey = response.next_unused_ots_index
  // console.log('ots:', ots)
  return ots
}

// Get wallet address state details
getBalance = (getAddress, callBack) => {
  const request = {
    address: addressForAPI(getAddress),
    network: selectedNetwork(),
  }
  const walletType = (getXMSSDetails() || {}).walletType
  if (walletType !== 'ledger') {
    stopLedgerOtsRecheck()
  }

  wrapMeteorCall('getAddressState', request, async (err, res) => {
    if (err || !res || !res.state) {
      console.log('err: ', err)
      Session.set('transferFromBalance', 0)
      Session.set('transferFromTokenState', [])
      Session.set('address', 'Error')
      Session.set('otsKeyEstimate', 0)
      Session.set('otsKeysRemaining', 0)
      Session.set('otsBitfield', {})
      Session.set('errorLoadingTransactions', true)
      Session.set('loadingTransactions', false)
      if (typeof callBack === 'function') {
        callBack(err || new Error('The node returned no address state'))
      }
    } else {
      if (res.state.address !== '') {
        Session.set('transferFromBalance', res.state.balance / SHOR_PER_QUANTA)
        Session.set('transferFromTokenState', res.state.tokens)
        Session.set('address', res)
      } else {
        // Wallet not found, put together an empty response
        Session.set('transferFromBalance', 0)
      }

      if (getXMSSDetails().walletType === 'seed') {
        // Collect next OTS key
        request.page_from = 1
        request.page_count = 1
        request.unused_ots_index_from = 0
        Meteor.call('getOTS', request, (error, result) => {
          const otsError = error || (!result || !Array.isArray(result.ots_bitfield_by_page)
            || !result.ots_bitfield_by_page[0]
            || !Array.isArray(result.ots_bitfield_by_page[0].ots_bitfield)
            ? new Error('The node returned no OTS data') : null)
          if (otsError) {
            console.log('getOTS error: ', otsError)
            Session.set('transferFromBalance', 0)
            Session.set('transferFromTokenState', [])
            Session.set('address', 'Error')
            Session.set('otsKeyEstimate', 0)
            Session.set('otsKeysRemaining', 0)
            Session.set('otsBitfield', {})
            Session.set('errorLoadingTransactions', true)
          } else {
            const totalSignatures = qrlAddressValdidator.hexString(
              res.state.address
            ).sig.number
            const ots = otsParse(result, totalSignatures)
            res.ots = ots
            res.ots.keysConsumed = res.state.used_ots_key_count
            const mergedKeys = Object.assign({}, res.ots.keys)
            const consumed = getLocallyConsumedOts(getAddress)
            let pendingKeys = 0
            consumed.forEach((index) => {
              if (mergedKeys[index] !== 1) {
                mergedKeys[index] = 1
                pendingKeys += 1
              }
            })
            const keysRemaining = Math.max(0, totalSignatures - res.ots.keysConsumed - pendingKeys)
            let nextKey = parseInt(res.ots.nextKey, 10)
            while (mergedKeys[nextKey] === 1 && nextKey < totalSignatures) {
              nextKey += 1
            }
            Session.set('otsBitfield', mergedKeys)
            Session.set('otsKeysRemaining', keysRemaining)
            Session.set('otsKeyEstimate', nextKey)
          }
          if (typeof callBack === 'function') {
            callBack(otsError)
          }
        })
      } else if (walletType === 'ledger') {
        // Collect next OTS key from Ledger Device
        console.log('-- Getting QRL Ledger Nano App State --')
        let callbackSent = false
        const finishLedgerLoad = () => {
          if (callbackSent) {
            return
          }
          callbackSent = true
          if (typeof callBack === 'function') {
            callBack()
          }
        }

        const cachedLedgerIndex = parseInt(
          (Session.get('walletStatus') || {}).xmss_index,
          10
        )
        if (Number.isInteger(cachedLedgerIndex) && cachedLedgerIndex >= 0) {
          setLedgerOtsSessions(getAddress, cachedLedgerIndex)
        } else {
          Session.set('otsBitfield', {})
        }

        requestLedgerState((ledgerErr, ledgerState) => {
          if (!ledgerErr && ledgerStateHasUsableOts(ledgerState)) {
            console.log('> Got Ledger Nano State from device')
            setLedgerOtsSessions(getAddress, ledgerState.xmss_index)
            stopLedgerOtsRecheck()
            finishLedgerLoad()
            return
          }

          if (ledgerErr) {
            console.log('-- Unable to read Ledger state while loading OTS --')
            console.log(ledgerErr)
          } else if (ledgerStateNeedsUnlock(ledgerState)) {
            console.log('-- Ledger is locked; waiting for unlock to refresh OTS state --')
          } else {
            console.log('-- Ledger state unavailable; waiting for device state recovery to refresh OTS --')
            console.log(ledgerState)
          }

          scheduleLedgerOtsRecheck(getAddress)
          finishLedgerLoad()
        })
      }
    }
    updateBalanceField()
  })
}

otsIndexUsed = (otsBitfield, index) => {
  if ((otsBitfield || {})[index] === 1) return true
  const wallet = getXMSSDetails() || {}
  if (wallet.walletType === 'seed' && wallet.address) {
    return getLocallyConsumedOts(wallet.address).has(Number(index))
  }
  return false
}

// Last-line check before a signature is produced, and the reuse modal to match.
//
// The create/generate step already checks the chosen index, but the user then
// sits on a confirmation screen - during which the same index can be consumed by
// another tab, or by going back and sending something else. Once XMSS_OBJECT
// signs, that one-time key is spent and reuse discloses it, so the check has to
// run again immediately before signing rather than only at generate time.
//
// Returns true when signing must be abandoned. Seed wallets reserve the index
// before signing, under a lock shared by windows with the same storage origin.
// A reservation remains consumed if the confirmation is cancelled while waiting;
// only the user can choose another index after checking their own OTS record.
otsKeyReuseBlocksSigning = async (otsKey) => {
  const wallet = getXMSSDetails() || {}
  if (wallet.walletType === 'seed') {
    try {
      const reserved = await localOtsReservations.reserve(
        wallet.address,
        otsKey,
        () => (Session.get('otsBitfield') || {})[otsKey] === 1
      )
      if (reserved) {
        if ((getXMSSDetails() || {}).address !== wallet.address) {
          window.walletUi.showModal('#otsReservationUnavailable')
          return true
        }
        markLocalOtsKeyAsConsumed(otsKey)
        return false
      }
    } catch (error) {
      console.error('Cannot safely reserve OTS Key Index:', error)
      window.walletUi.showModal('#otsReservationUnavailable')
      return true
    }
    window.walletUi.showModal('#otsKeyReuseDetected')
    return true
  }

  if (otsIndexUsed(Session.get('otsBitfield') || {}, otsKey)) {
    window.walletUi.showModal('#ledgerOtsKeyReuseDetected')
    return true
  }
  return false
}

// Total OTS keys the open address can ever sign with: 2^(XMSS tree height).
otsKeysTotal = () => {
  const height = parseInt((getXMSSDetails() || {}).height, 10)
  if (!Number.isInteger(height) || height <= 0) {
    return 0
  }
  return 2 ** height
}

// Shared rules for the OTS Key Index field. An index at or above the tree's key
// count can never be signed by the node, so the transaction would sit pending
// forever if we let it through.
otsKeyValidationRules = () => {
  const rules = [
    {
      type: 'empty',
      prompt: 'You must enter an OTS Key Index',
    },
    {
      type: 'number',
      prompt: 'OTS Key Index must be a number',
    },
    {
      type: 'integer',
      prompt: 'OTS Key Index must be a whole number',
    },
    {
      type: 'min[0]',
      prompt: 'OTS Key Index cannot be negative',
    },
  ]

  const keysTotal = otsKeysTotal()
  if (keysTotal > 0) {
    rules.push({
      type: `max[${keysTotal - 1}]`,
      prompt: `OTS Key Index must be between 0 and ${keysTotal - 1} for this address`,
    })
  }

  return rules
}

// Shared rules for the transaction fee field. maxDecimals is opt-in as only the
// forms that register that rule can enforce it.
feeValidationRules = ({ maxDecimals = false } = {}) => {
  const rules = [
    {
      type: 'empty',
      prompt: 'You must enter a fee',
    },
    {
      type: 'number',
      prompt: 'Fee must be a number',
    },
    {
      type: 'min[0]',
      prompt: 'Fee cannot be negative',
    },
  ]

  if (maxDecimals) {
    rules.push({
      type: 'maxDecimals',
      prompt: 'You can only enter up to 9 decimal places in the fee field',
    })
  }

  rules.push({
    type: 'withinBalance',
    prompt: 'Fee is greater than the balance of this address',
  })

  return rules
}

// A fee the address cannot cover is relayed but never mined, leaving the
// transaction pending forever while the OTS key it consumed is already spent.
// Balance loads asynchronously, so an unknown balance must not block submission.
if (typeof window !== 'undefined' && window.walletUi) {
  window.walletUi.addFormRule('withinBalance', (value) => {
    const amount = Number(value)
    if (!Number.isFinite(amount)) {
      return true
    }
    const balance = Number(Session.get('transferFromBalance'))
    if (!Number.isFinite(balance)) {
      return true
    }
    return amount <= balance
  })
}

loadAddressTransactions = (a, p) => {
  const addresstx = Buffer.from(a.substring(1), 'hex')
  const request = {
    address: addresstx,
    network: selectedNetwork(),
    item_per_page: 10,
    page_number: p,
  }

  Session.set('addressTransactions', [])
  Session.set('loadingTransactions', true)

  wrapMeteorCall('getTransactionsByAddress', request, (err, res) => {
    if (err) {
      console.log('err:', err)
    }
    // console.log('res:', res)
    if (err) {
      Session.set('addressTransactions', { error: err })
      Session.set('errorLoadingTransactions', true)
    } else {
      Session.set('active', p)

      const transactions = []
      const thisAddress = a
      _.each(res.transactions_detail, (transaction) => {
        const y = transaction
        // Update timestamp from unix epoch to human readable time/date.
        if (moment.unix(transaction.timestamp).isValid()) {
          y.timestamp = moment
            .unix(transaction.timestamp)
            .format('HH:mm D MMM YYYY')
        } else {
          y.timestamp = 'Unconfirmed Tx'
        }
        // Set total received amount if sent to this address
        let thisReceivedAmount = 0
        let totalSent = 0
        if (y.tx.transactionType === 'transfer') {
          _.each(y.tx.transfer.addrs_to, (output, index) => {
            totalSent += parseFloat(
              y.tx.transfer.amounts[index] / SHOR_PER_QUANTA
            )
            if (output === thisAddress) {
              thisReceivedAmount += parseFloat(
                y.tx.transfer.amounts[index] / SHOR_PER_QUANTA
              )
            }
          })
        }
        if (y.tx.transactionType === 'transfer_token') {
          // FIXME: sort token decimals here
          _.each(y.tx.transfer_token.addrs_to, (output, index) => {
            totalSent += parseFloat(y.tx.transfer_token.amounts[index])
            if (output === thisAddress) {
              thisReceivedAmount += parseFloat(
                y.tx.transfer_token.amounts[index]
              )
            }
          })
        }
        y.thisReceivedAmount = numberToString(thisReceivedAmount)
        y.totalTransferred = totalSent
        let tokensToShow = Session.get('tokenList')
        try {
          if (BetterStorage.fetch('tokenList')[thisAddress].length > 0) {
            tokensToShow = BetterStorage.fetch('tokenList')[thisAddress]
          }
        } catch (e) {
          tokensToShow = []
        }
        if (y.tx.transactionType === 'transfer_token') {
          if (
            tokensToShow.find(
              (t) => t.hash === y.tx.transfer_token.token_txhash
            )
          ) {
            transactions.push(y)
          }
        } else {
          transactions.push(y)
        }
        Session.set('addressTransactions', transactions)
      })
      Session.set('loadingTransactions', false)
      Session.set('errorLoadingTransactions', false)
      $('#noTransactionsFound').show()
    }
  })
}

const getFromStorage = (addr) => {
  Session.set('tokenList', [])
  try {
    if (BetterStorage.fetch('tokenList')[addr].length > 0) {
      Session.set('tokenList', BetterStorage.fetch('tokenList')[addr])
    }
  } catch (e) {
    return null
  }
  return null
}

function checkSymbolBytesIsNFT(tokenSymbolBytes) {
  // check if tokenSymbolBytes (a Buffer) is a NFT
  // if tokenSymbolBytes is a NFT, return true
  // if tokenSymbolBytes is not a NFT, return false
  if (
    Buffer.from('00FF00FF', 'hex').compare(tokenSymbolBytes.slice(0, 4)) === 0
  ) {
    return true
  }
  return false
}

const getTokenBalances = (getAddress, callback) => {
  const request = {
    address: Buffer.from(getAddress.substring(1), 'hex'),
    network: selectedNetwork(),
  }
  const tokensHeld = []
  const tokensHeldFiltered = []
  Meteor.call('getFullAddressState', request, (err, res) => {
    if (err) {
      // TODO - Error handling
    } else {
      // Now for each res.state.token we find, go discover token name and symbol
      // eslint-disable-next-line
      if (res.state.address !== '') {
        // TODO: filter tokens HERE
        getFromStorage(res.state.address)
        const tokensToShow = Session.get('tokenList')
        Object.keys(res.state.tokens).forEach((key) => {
          const tokenHash = key
          const tokenBalance = res.state.tokens[key]

          const thisToken = {}

          const req = {
            query: Buffer.from(tokenHash, 'hex'),
            network: selectedNetwork(),
          }

          Meteor.call('getObject', req, (objErr, objRes) => {
            if (err) {
              // TODO - Error handling here
              console.log('err:', objErr)
            } else {
              // Check if this is a token hash.
              // eslint-disable-next-line
              if (objRes.transaction.tx.transactionType !== 'token') {
                // TODO - Error handling here
              } else {
                const tokenDetails = objRes.transaction.tx.token
                thisToken.hash = tokenHash
                thisToken.name = bytesToString(tokenDetails.name)
                thisToken.symbol = bytesToString(tokenDetails.symbol) // eslint-disable-next-line
                thisToken.balance =
                  tokenBalance / 10 ** tokenDetails.decimals
                thisToken.decimals = tokenDetails.decimals
                let nft = {}
                const symbol = Buffer.from(tokenDetails.symbol).toString('hex')
                if (symbol.slice(0, 8) === '00ff00ff') {
                  const nftBytes = Buffer.concat([
                    Buffer.from(tokenDetails.symbol),
                    Buffer.from(tokenDetails.name),
                  ])
                  const idBytes = Buffer.from(nftBytes.slice(4, 8))
                  const cryptoHashBytes = Buffer.from(nftBytes.slice(8, 40))
                  const id = Buffer.from(idBytes).toString('hex')
                  const provider = `Q${Buffer.from(
                    objRes.transaction.addr_from
                  ).toString('hex')}`
                  const providerDetails = {
                    known: false,
                  }
                  _.each(qrlNft.providers, (providerList) => {
                    if (providerList.id.slice(2, 10) === id) {
                      _.each(providerList.addresses, (address) => {
                        if (address === provider) {
                          providerDetails.known = true
                          providerDetails.name = providerList.name
                          providerDetails.url = providerList.url
                        }
                      })
                    }
                  })
                  nft = {
                    provider,
                    providerDetails,
                    txhash: Buffer.from(
                      objRes.transaction.tx.transaction_hash
                    ).toString('hex'),
                    type: 'CREATE NFT',
                    id,
                    hash: Buffer.from(cryptoHashBytes).toString('hex'),
                  }
                  thisToken.nft = nft
                }
                tokensHeld.push(thisToken)
                if (symbol.slice(0, 8) === '00ff00ff') {
                  tokensHeldFiltered.push(thisToken)
                  Session.set('tokensHeldFiltered', tokensHeldFiltered)
                }
                Session.set('tokensHeld', tokensHeld)
                if (tokensToShow.filter((t) => t.hash === key).length > 0) {
                  if (symbol.slice(0, 8) !== '00ff00ff') {
                    tokensHeldFiltered.push(thisToken)
                    Session.set('tokensHeldFiltered', tokensHeldFiltered)
                  }
                }
                Session.set('tokensHeldFiltered', tokensHeldFiltered)
              }
            }
          })
        })
      }
    }
  })
  $('#tokenBalancesLoading').hide()
  $('#nftBalancesLoading').hide()
}

updateBalanceField = () => {
  try {
    const selectedType = document.getElementById('amountType').value

    // Quanta Balances
    if (selectedType === 'quanta') {
      Session.set('balanceAmount', Session.get('transferFromBalance'))
      Session.set('balanceSymbol', 'Quanta')
      $('#showMessageField').show()
    } else {
      $('#showMessageField').hide()
      // First extract the token Hash
      const tokenHash = selectedType.split('-')[1]

      // Now calculate the token balance.
      _.each(Session.get('tokensHeld'), (token) => {
        console.log(token)
        if (token.hash === tokenHash) {
          Session.set('balanceAmount', token.balance)
          if (!token.nft) {
            Session.set('balanceSymbol', token.symbol)
          } else {
            Session.set('balanceSymbol', 'NFT')
          }
        }
      })
    }
  } catch (error) {
    console.log('error caught:', error)
    // not in main transfer page, so use transferFromBalance session
    Session.set('balanceAmount', Session.get('transferFromBalance'))
    Session.set('balanceSymbol', 'Quanta')
  }
}

refreshTransferPage = (callback) => {
  resetLocalStorageState()

  // Wait for QRLLIB to load
  waitForQRLLIB(function () {
    // Set transfer from address
    Session.set('transferFromAddress', getXMSSDetails().address)
    // Get Tokens and Balances
    getTokenBalances(getXMSSDetails().address, function () {
      // Update balance field
      updateBalanceField()

      $('#tokenBalancesLoading').hide()

      // Render dropdown
      window.walletUi.initDropdowns('select')
    })
    // Get address balance
    getBalance(getXMSSDetails().address, function (balanceError) {
      const addressState = Session.get('address')
      if (balanceError || !addressState || !addressState.state) {
        Session.set('pages', [])
        Session.set('errorLoadingTransactions', true)
        if (typeof callback === 'function') {
          callback(balanceError || new Error('Address state is unavailable'))
        }
        return
      }
      // Load Wallet Transactions
      const numPages = Math.ceil(addressState.state.transaction_hash_count / 10)
      const pages = []
      while (pages.length !== numPages) {
        pages.push({
          number: pages.length + 1,
          from: (pages.length + 1) * 10 + 1,
          to: (pages.length + 1) * 10 + 10,
        })
      }
      Session.set('pages', pages)
      Session.set('active', 1)
      Session.set('fetchedTx', false)
      loadAddressTransactions(getXMSSDetails().address, 1)
      if (typeof callback === 'function') {
        callback(null)
      }
    })
  })
}

ledgerHasNoTokenSupport = () => {
  // Ledger Nano not supported here.
  if (getXMSSDetails().walletType === 'ledger') {
    window.walletUi.showModal('#ledgerNotSupported', {
      onApprove: () => {
        const reloadPath = FlowRouter.path('/transfer', {})
        FlowRouter.go(reloadPath)
      },
      onHide: () => {
        const reloadPath = FlowRouter.path('/transfer', {})
        FlowRouter.go(reloadPath)
      },
      onDeny: () => {
        const reloadPath = FlowRouter.path('/transfer', {})
        FlowRouter.go(reloadPath)
      },
    })
  }
}

// Reset wallet localstorage state
resetLocalStorageState = () => {
  Session.set('address', '')
  Session.set('addressFormat', 'hex')
  Session.set('addressTransactions', '')
  Session.set('transferFromAddress', '')
  Session.set('transferFromBalance', '')
  Session.set('transferFromTokenState', '')
  Session.set('xmssHeight', '')
  Session.set('tokensHeld', '')
  Session.set('otsKeyEstimate', '')
  Session.set('balanceAmount', '')
  Session.set('balanceSymbol', '')
  Session.set('otsBitfield', '')
  Session.set('active', 1)
  Session.set('pages', [])
}

function logRequestResponse(request, response) {
  console.log('DEBUG - Invalid Request and Response Identified')
  console.log('---Request---')
  console.log(request)
  console.log('---Response---')
  console.log(response)
  console.log('---END---')
}

// Function to validate that request and response payloads of transactions match the user intention
nodeReturnedValidResponse = (request, response, type, tokenDecimals = 0) => {
  // First validate fields shared across all transaction types
  // Validate fee
  if (request.fee / SHOR_PER_QUANTA !== response.fee) {
    console.log('Transaction Validation - Fee mismatch')
    logRequestResponse(request, response)
    return false
  }

  // Validate that the request payload matches the response data for a standard transaction
  if (type === 'transferCoins') {
    // Validate From address
    if (!Buffer.from(request.fromAddress).equals(Buffer.from(response.from))) {
      console.log('Transaction Validation - From address mismatch')
      logRequestResponse(request, response)
      return false
    }

    // Validate output (to addresses and amounts)
    // Modify structure of request payload to match response payload
    const requestOutputs = []
    for (let i = 0; i < request.addresses_to.length; i += 1) {
      const thisOutput = {
        address: request.addresses_to[i],
        amount: request.amounts[i] / SHOR_PER_QUANTA,
      }
      requestOutputs.push(thisOutput)
    }

    // Now check count of outputs on request and response matches
    if (requestOutputs.length !== response.outputs.length) {
      console.log('Transaction Validation - Outputs length mismatch')
      logRequestResponse(request, response)
      return false
    }

    // Now check that all outputs are identical
    for (let i = 0; i < requestOutputs.length; i += 1) {
      if (
        !Buffer.from(requestOutputs[i].address).equals(
          Buffer.from(response.outputs[i].address)
        )
      ) {
        // eslint-disable-line
        console.log('Transaction Validation - Output address mismatch')
        logRequestResponse(request, response)
        return false
      }
      if (requestOutputs[i].amount !== response.outputs[i].amount) {
        console.log('Transaction Validation - Output amount mismatch')
        logRequestResponse(request, response)
        return false
      }
    }

    // If we got here, everything matches the request
    return true
    // Validate that the request payload matches the response data for a token transfer transaction
  } if (type === 'createTokenTransferTxn') {
    // eslint-disable-line
    // Validate From address
    if (!Buffer.from(request.addressFrom).equals(Buffer.from(response.from))) {
      console.log('Transaction Validation - From address mismatch')
      logRequestResponse(request, response)
      return false
    }

    // Validate token hash
    if (
      bytesToString(request.tokenHash)
      !== Buffer.from(response.tokenHash).toString('hex')
    ) {
      console.log('Transaction Validation - Token Hash mismatch')
      logRequestResponse(request, response)
      return false
    }

    // Validate output (to addresses and amounts)
    // Modify structure of request payload to match response payload
    const requestOutputs = []
    for (let i = 0; i < request.addresses_to.length; i += 1) {
      const thisOutput = {
        address: request.addresses_to[i],
        amount: request.amounts[i] / Math.pow(10, tokenDecimals), // eslint-disable-line
      }
      requestOutputs.push(thisOutput)
    }

    // Now check count of outputs on request and response matches
    if (requestOutputs.length !== response.outputs.length) {
      console.log('Transaction Validation - Outputs length mismatch')
      logRequestResponse(request, response)
      return false
    }

    // Now check that all outputs are identical
    for (let i = 0; i < requestOutputs.length; i += 1) {
      if (
        !Buffer.from(requestOutputs[i].address).equals(
          Buffer.from(response.outputs[i].address)
        )
      ) {
        // eslint-disable-line
        console.log('Transaction Validation - Output address mismatch')
        logRequestResponse(request, response)
        return false
      }
      if (requestOutputs[i].amount !== response.outputs[i].amount) {
        console.log('Transaction Validation - Output amount mismatch')
        logRequestResponse(request, response)
        return false
      }
    }
    // If we got here, everything matches the request
    return true
    // Validate that the request payload matches the response data for a token creation transaction
  } if (type === 'createTokenTxn') {
    if (checkSymbolBytesIsNFT(request.symbol)) {
      console.log('VALIDATING NFT CREATION TRANSACTION')
      // NFT
      // Validate From address
      if (
        !Buffer.from(request.addressFrom).equals(Buffer.from(response.from))
      ) {
        console.log('Transaction Validation - From address mismatch')
        logRequestResponse(request, response)
        return false
      }

      // Validate Owner address
      if (!Buffer.from(request.owner).equals(Buffer.from(response.owner))) {
        console.log('Transaction Validation - Owner address mismatch')
        logRequestResponse(request, response)
        return false
      }

      // Validate Token Symbol
      if (!Buffer.from(request.symbol).equals(Buffer.from(response.symbol, 'ascii'))) {
        console.log('Transaction Validation - Token symbol mismatch')
        logRequestResponse(request, response)
        return false
      }

      // Validate Token Name
      if (!Buffer.from(request.name).equals(Buffer.from(response.name, 'ascii'))) {
        console.log('Transaction Validation - Token name mismatch')
        logRequestResponse(request, response)
        return false
      }

      // Validate Token decimals
      if (request.decimals !== response.decimals) {
        console.log('Transaction Validation - Token decimals mismatch')
        logRequestResponse(request, response)
        return false
      }

      // Now check count of initial balances
      if (request.initialBalances.length !== response.initialBalances.length) {
        console.log('Transaction Validation - Initial balances length mismatch')
        logRequestResponse(request, response)
        return false
      }

      // Now check that all initial balances  are identical
      for (let i = 0; i < request.initialBalances.length; i += 1) {
        if (
          !Buffer.from(request.initialBalances[i].address).equals(
            Buffer.from(response.initialBalances[i].address)
          )
        ) {
          //eslint-disable-line
          console.log(
            'Transaction Validation - Initial balance address mismatch'
          )
          logRequestResponse(request, response)
          return false
        }
        if (
          request.initialBalances[i].amount
          !== parseInt(response.initialBalances[i].amount, 10)
        ) {
          console.log(
            'Transaction Validation - Initial balance amount mismatch'
          )
          logRequestResponse(request, response)
          return false
        }
      }
    } else {
      // Standard token
      // Validate From address
      if (
        !Buffer.from(request.addressFrom).equals(Buffer.from(response.from))
      ) {
        console.log('Transaction Validation - From address mismatch')
        logRequestResponse(request, response)
        return false
      }

      // Validate Owner address
      if (!Buffer.from(request.owner).equals(Buffer.from(response.owner))) {
        console.log('Transaction Validation - Owner address mismatch')
        logRequestResponse(request, response)
        return false
      }

      // Validate Token Symbol
      if (bytesToString(request.symbol) !== response.symbol) {
        console.log('Transaction Validation - Token symbol mismatch')
        logRequestResponse(request, response)
        return false
      }

      // Validate Token Name
      if (bytesToString(request.name) !== response.name) {
        console.log('Transaction Validation - Token name mismatch')
        logRequestResponse(request, response)
        return false
      }

      // Validate Token decimals
      if (request.decimals !== response.decimals) {
        console.log('Transaction Validation - Token decimals mismatch')
        logRequestResponse(request, response)
        return false
      }

      // Now check count of initial balances
      if (request.initialBalances.length !== response.initialBalances.length) {
        console.log('Transaction Validation - Initial balances length mismatch')
        logRequestResponse(request, response)
        return false
      }

      // Now check that all initial balances  are identical
      for (let i = 0; i < request.initialBalances.length; i += 1) {
        if (
          !Buffer.from(request.initialBalances[i].address).equals(
            Buffer.from(response.initialBalances[i].address)
          )
        ) {
          //eslint-disable-line
          console.log(
            'Transaction Validation - Initial balance address mismatch'
          )
          logRequestResponse(request, response)
          return false
        }
        if (
          request.initialBalances[i].amount
          !== parseInt(response.initialBalances[i].amount, 10)
        ) {
          console.log(
            'Transaction Validation - Initial balance amount mismatch'
          )
          logRequestResponse(request, response)
          return false
        }
      }
    }
    // If we got here, everything matches the request
    return true
  } if (type === 'createMessageTxn') {
    // Validate Message
    if (bytesToString(request.message) !== response.message) {
      console.log('Transaction Validation - Message mismatch')
      logRequestResponse(request, response)
      return false
    }

    // If we got here, everything matches the request
    return true
  } if (type === 'createGithubTxn') {
    // Validate Message
    if (bytesToString(request.message) !== response.message) {
      console.log('Transaction Validation - Github Message mismatch')
      logRequestResponse(request, response)
      return false
    }

    // If we got here, everything matches the request
    return true
  } if (type === 'createKeybaseTxn') {
    // Validate Message
    if (bytesToString(request.message) !== response.message) {
      console.log('Transaction Validation - Keybase Message mismatch')
      logRequestResponse(request, response)
      return false
    }

    // If we got here, everything matches the request
    return true
  } if (type === 'multiSigCreate') {
    if (!Buffer.from(request.master_addr).equals(Buffer.from(response.from))) {
      console.log('Transaction Validation - Creator mismatch')
      logRequestResponse(request, response)
      return false
    }
    // The loops below only walk the request's entries, so without an exact
    // cardinality check a node could append an extra signatory and weight that
    // never get compared but do enter the signed digest.
    if (
      request.signatories.length !== response.outputs.length
      || request.weights.length !== response.outputs.length
    ) {
      console.log('Transaction Validation - Signatories length mismatch')
      logRequestResponse(request, response)
      return false
    }
    let testOutputs = true
    _.each(request.signatories, (item, index) => {
      if (
        !Buffer.from(item).equals(Buffer.from(response.outputs[index].address))
      ) {
        console.log('Transaction Validation - Signatories mismatch')
        logRequestResponse(request, response)
        testOutputs = false
      }
      if (request.weights[index] !== response.outputs[index].weight) {
        console.log('Transaction Validation - Weights mismatch')
        logRequestResponse(request, response)
        testOutputs = false
      }
    })
    if (testOutputs === false) {
      return false
    }
    // A lowered threshold weakens the multisig authorisation policy, so this
    // must reject rather than fall through to the return true below.
    if (request.threshold !== response.threshold) {
      console.log('Transaction Validation - Threshold mismatch')
      logRequestResponse(request, response)
      return false
    }
    if (!Buffer.from(request.xmssPk).equals(Buffer.from(response.xmssPk))) {
      console.log('Transaction Validation - XMSS PK mismatch')
      logRequestResponse(request, response)
      return false
    }
    // if we've made it here all the MS_CREATE details match
    return true
  } if (type === 'multiSigSpend') {
    if (
      !Buffer.from(request.multi_sig_address).equals(
        Buffer.from(response.multi_sig_address)
      )
    ) {
      console.log('Transaction Validation - Multisig Address mismatch')
      logRequestResponse(request, response)
      return false
    }
    if (!Buffer.from(request.master_addr).equals(Buffer.from(response.from))) {
      console.log('Transaction Validation - Creator mismatch')
      logRequestResponse(request, response)
      return false
    }
    // As with create, an appended output would never be compared by the loop
    // below but would still be signed and relayed.
    if (
      request.addrs_to.length !== response.outputs.length
      || request.amounts.length !== response.outputs.length
    ) {
      console.log('Transaction Validation - Outputs length mismatch')
      logRequestResponse(request, response)
      return false
    }
    let testOutputs = true
    _.each(request.addrs_to, (item, index) => {
      if (
        !Buffer.from(item).equals(Buffer.from(response.outputs[index].address))
      ) {
        console.log('Transaction Validation - Recipient address mismatch')
        logRequestResponse(request, response)
        testOutputs = false
      }
      if (!new BigNumber(request.amounts[index]).eq(response.outputs[index].amount)) {
        console.log('Transaction Validation - Send amount mismatch')
        logRequestResponse(request, response)
        testOutputs = false
      }
    })
    if (testOutputs === false) {
      return false
    }
    if (
      request.expiry_block_number !== parseInt(response.expiry_block_number, 10)
    ) {
      console.log('Transaction Validation - Expiry block number mismatch')
      logRequestResponse(request, response)
      return false
    }
    if (!Buffer.from(request.xmssPk).equals(Buffer.from(response.xmssPk))) {
      console.log('Transaction Validation - XMSS PK mismatch')
      logRequestResponse(request, response)
      return false
    }
    // if we've made it here all the MS_SPEND details match
    return true
  } if (type === 'multiSigVote') {
    if (!Buffer.from(request.master_addr).equals(Buffer.from(response.from))) {
      console.log('Transaction Validation - Creator mismatch')
      logRequestResponse(request, response)
      return false
    }
    if (
      !Buffer.from(request.shared_key).equals(Buffer.from(response.shared_key))
    ) {
      console.log('Transaction Validation - Shared key mismatch')
      logRequestResponse(request, response)
      return false
    }
    if (request.unvote !== response.unvote) {
      console.log('Transaction Validation - Vote status [unvote flag] mismatch')
      logRequestResponse(request, response)
      return false
    }
    if (!Buffer.from(request.xmssPk).equals(Buffer.from(response.xmssPk))) {
      console.log('Transaction Validation - XMSS PK mismatch')
      logRequestResponse(request, response)
      return false
    }
    // if we've made it here all the MS_VOTE details match
    return true
  }

  // We should not get this far - return false as failsafe
  return false
}

export function checkIfLedgerTreesMatch() {
  const appLedger = hexOrB32(Session.get('transferFromAddress'))
  console.log('appLedger', appLedger)
  console.log('-- Getting QRL Ledger Nano Public Key --')
  if (isElectrified()) {
    const retry = Meteor.setInterval(() => {
      Meteor.call('ledgerPublicKey', [], (err, data) => {
        if (data.error_message !== 'Timeout') {
          Meteor.clearInterval(retry)
          console.log('> Got Ledger Public Key from USB')
          // Convert Uint to hex
          const pkHex = Buffer.from(data.public_key).toString('hex')
          // Get address from pk
          const qAddress = QRLLIB.getAddress(pkHex)
          const ledgerQAddress = `Q${qAddress}`
          console.log(ledgerQAddress)
          if (appLedger !== ledgerQAddress) {
            console.log('Trees switched: logout!')
            Session.set('closedWithError', 'XMSS-trees-change')
            FlowRouter.go('/close')
          }
          // callback(null, data)
        }
      })
    }, 2000)
  } else {
    createTransport().then(
      (QrlLedger) => {
        QrlLedger.publickey()
          .then(
            (data) => {
              if (ledgerReturnedError()) {
                console.log('-- Ledger error --')
              } else {
                console.log('> Got Ledger Public Key from WebUSB')
                // Convert Uint to hex
                const pkHex = Buffer.from(data.public_key).toString('hex')
                // Get address from pk
                const qAddress = QRLLIB.getAddress(pkHex)
                const ledgerQAddress = `Q${qAddress}`
                console.log(ledgerQAddress)
                if (appLedger !== ledgerQAddress) {
                  console.log('Trees switched: logout!')
                  Session.set('closedWithError', 'XMSS-trees-change')
                  FlowRouter.go('/close')
                }
                // callback(null, data)
              }
            },
            (e) => {
              console.log(`-- Ledger error: ${e} --`)
            }
          )
          .catch((e) => {
            console.log(`-- Ledger error: ${e} --`)
          })
          .catch((e) => {
            console.log(`-- Ledger error: ${e} --`)
          })
      },
      (e) => {
        console.log(`-- Ledger error: ${e} --`)
      }
    )
  }
}
