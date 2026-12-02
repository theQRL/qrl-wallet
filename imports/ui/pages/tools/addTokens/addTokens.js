import { Session } from 'meteor/session'
import BetterStorage from 'meteor-better-storage'

const storeTokenList = (address, list) => {
  const stored = BetterStorage.fetch('tokenList') || {}
  stored[address] = list
  BetterStorage.set('tokenList', stored)
  Session.set('tokenList', list)
}

const addToken = (token, address) => {
  const list = Session.get('tokenList') || []
  if (list.some(item => item.hash === token.hash)) {
    Session.set('tokenHashError', 'This token is already listed.')
    return
  }
  storeTokenList(address, [...list, token])
  Session.set('tokenSearch', (Session.get('tokenSearch') || []).filter(
    item => item.hash !== token.hash
  ))
  Session.set('tokenHashError', '')
}

Template.appAddTokens.helpers({
  searchItemsFound() {
    let x = false
    if (Session.get('tokenSearch').length > 0 || Session.get('searchShown') === false) {
      x = true
    }
    return x
  },
  tokens() {
    return Session.get('tokenList')
  },
  tokenSearch() {
    return Session.get('tokenSearch')
  },
  tokenHashError() {
    return Session.get('tokenHashError')
  },
  tokenHashLoading() {
    return Session.get('tokenHashLoading')
  },
})

Template.appAddTokens.events({
  'click #searchButton': function () {
    Session.set('searchShown', true)
    const held = Session.get('tokensHeld')
    const list = Session.get('tokenList')
    const search = held
    if (list.length > 0) {
      const newSearch = []
      held.forEach((element) => {
        if (!list.find((token) => token.hash === element.hash)) {
          newSearch.push(element)
        }
      })
      Session.set('tokenSearch', newSearch)
    } else {
      Session.set('tokenSearch', search)
    }
  },
  'click .addClick': function (event) {
    const hashToAdd = event.currentTarget.getAttribute('hash')
    const held = Session.get('tokensHeld') || []
    const tokenToAdd = held.find(
      (token) => token.hash === hashToAdd
    )
    if (tokenToAdd) {
      addToken(tokenToAdd, Session.get('address').state.address)
    }
  },
  'click #addTokenByHash': function () {
    if (Session.get('tokenHashLoading')) return
    const input = document.getElementById('tokenCreationHash')
    const hash = input.value.trim().replace(/^0x/i, '').toLowerCase()
    if (!/^[0-9a-f]{64}$/.test(hash)) {
      Session.set('tokenHashError', 'Enter a 64-character token creation transaction hash.')
      return
    }

    const address = Session.get('address').state.address
    if ((Session.get('tokenList') || []).some(token => token.hash === hash)) {
      Session.set('tokenHashError', 'This token is already listed.')
      return
    }

    Session.set('tokenHashError', '')
    Session.set('tokenHashLoading', true)
    Meteor.call('getObject', {
      query: Buffer.from(hash, 'hex'),
      network: selectedNetwork(),
    }, (err, res) => {
      if (!document.contains(input)) return
      Session.set('tokenHashLoading', false)
      if (Session.get('address')?.state?.address !== address) {
        return
      }
      const tx = res && res.transaction && res.transaction.tx
      if (err || !tx) {
        Session.set('tokenHashError', 'Could not load that transaction from the connected node.')
        return
      }
      if (tx.transactionType !== 'token' || !tx.token) {
        Session.set('tokenHashError', 'That hash is not a token creation transaction.')
        return
      }

      const held = (Session.get('tokensHeld') || []).find(token => token.hash === hash)
      const token = {
        hash,
        name: Buffer.from(tx.token.name).toString('utf8'),
        symbol: Buffer.from(tx.token.symbol).toString('utf8'),
        decimals: Number(tx.token.decimals),
        balance: held ? held.balance : 0,
      }
      addToken(token, address)
      if (input.value.trim().replace(/^0x/i, '').toLowerCase() === hash) {
        input.value = ''
      }
    })
  },
  'click .removeClick': function (event) {
    Session.set('searchShown', false)
    Session.set('tokenSearch', [])
    const hashToRemove = event.currentTarget.getAttribute('hash')
    const list = Session.get('tokenList')
    const newList = list.filter(
      (token) => token.hash !== hashToRemove
    )
    const addr = Session.get('address').state.address
    storeTokenList(addr, newList)
  },
})

Template.appAddTokens.onRendered(function () {
  Session.set('tokenSearch', [])
  Session.set('searchShown', false)
  Session.set('tokenHashError', '')
  Session.set('tokenHashLoading', false)
  const addr = Session.get('address').state.address
  Session.set('tokenList', [])
  try {
    if (BetterStorage.fetch('tokenList')[addr].length > 0) {
      Session.set('tokenList', BetterStorage.fetch('tokenList')[addr])
    }
  } catch (e) {
    return null
  }
  return null
})
