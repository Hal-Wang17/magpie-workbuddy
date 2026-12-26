import { randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { execute } from './bridge.mjs'
import { network } from './network.mjs'
import { createResources } from './resources.mjs'
import { nativeCall } from './desktop.mjs'

const locks = new Map()
const stores = new Map()

function stateFor(context) {
  if (context.flow) return context.state ??= new Map()
  const record = context.record
  if (!record) throw new Error('WorkBuddy 需要登录')
  const key = JSON.stringify([record.identity, record.secret.enterpriseId, record.secret.oneidAccountId])
  let store = stores.get(key)
  if (!store) {
    store = new Map()
    stores.set(key, store)
  }
  return store
}

function changeState(store, params, write) {
  const key = JSON.stringify([params.scope, params.conversation, params.key])
  let previous = store.get(key)
  if (previous?.until && previous.until <= Date.now()) {
    store.delete(key)
    previous = undefined
  }
  const revision = previous?.revision ?? 0
  const schema = previous?.schema ?? params.schema
  if (!write) return { schema, revision, value: previous?.value ?? null, compatible: schema === params.schema }
  if (params.revision !== revision) return { updated: false }
  if (store.size > 512) {
    for (const [id, item] of store) if (item.until && item.until <= Date.now()) store.delete(id)
  }
  store.set(key, { value: params.value, schema: params.schema, revision: revision + 1,
    until: params.ttl_ms > 0 ? Date.now() + params.ttl_ms : 0 })
  return { updated: true }
}

async function takeLock(key, signal) {
  while (locks.has(key)) {
    signal.throwIfAborted()
    await locks.get(key)
  }
  signal.throwIfAborted()
  let release
  const wait = new Promise(resolve => { release = resolve })
  locks.set(key, wait)
  return () => {
    if (locks.get(key) === wait) locks.delete(key)
    release()
  }
}

export async function run(method, params = {}, context = {}) {
  const local = new AbortController()
  const signal = context.signal ? AbortSignal.any([context.signal, local.signal]) : local.signal
  const resources = context.resources ?? createResources()
  const http = network(signal, resources)
  const held = new Map()
  const account = context.record?.identity
  async function host(name, input) {
    signal.throwIfAborted()
    switch (name) {
      case 'clock.now': return Date.now()
      case 'clock.sleep': return delay(Math.min(60_000, input.milliseconds), null, { signal })
      case 'random.bytes': {
        if (!Number.isInteger(input.length) || input.length < 0 || input.length > 65536) throw new Error('随机数长度无效')
        return randomBytes(input.length).toString('base64')
      }
      case 'state.get':
      case 'state.compare_exchange': {
        const write = name === 'state.compare_exchange'
        if (input.scope === 'account' && input.key === 'refresh-journal') return context.journal(input, write)
        return changeState(stateFor(context), input, write)
      }
      case 'lock.acquire': {
        const key = JSON.stringify([account ?? context.flow, input.scope, input.conversation])
        const isAccount = !input.scope || input.scope === 'account'
        const release = isAccount && context.acquire ? await context.acquire(signal) : await takeLock(key, signal)
        const id = randomUUID()
        held.set(id, release)
        return id
      }
      case 'lock.release': {
        await held.get(input.id)?.()
        held.delete(input.id)
        return null
      }
      case 'account.get': {
        if (!context.record) throw new Error('请先登录 WorkBuddy国内版')
        return context.record
      }
      case 'account.update': return context.update(input)
      case 'catalog.get': return {}
      case 'ledger.get': return stateFor(context).get('ledger:' + input.kind) ?? null
      case 'ledger.put': {
        stateFor(context).set('ledger:' + input.kind, input.value)
        return null
      }
      case 'request.context': return { client_stream: params.body?.stream === true }
      case 'protocol.open': {
        if (input.protocol !== 'chat') throw new Error('WorkBuddy 需要 Chat Completions 协议')
        return { id: 'chat' }
      }
      case 'protocol.push': {
        if (input.id !== 'chat') throw new Error('WorkBuddy 流式响应编号无效')
        return { data: input.data }
      }
      case 'protocol.close': return null
      case 'stream.head': return context.head(input)
      case 'stream.chunk': return context.chunk(Buffer.from(input.data, 'base64'))
      case 'http.open':
      case 'http.read':
      case 'http.close': return http.handle(name, input)
      case 'native.call': return nativeCall(input, context.desktopOptions)
      default: {
        if (name.startsWith('resource.')) return resources.handle(name, input)
        throw Object.assign(new Error('暂未接入 WorkBuddy 宿主接口 ' + name), { code: 'unsupported' })
      }
    }
  }
  try {
    return await execute(method, account ? { ...params, account } : params, host, signal)
  } catch (error) {
    if (error.code === 'refresh_identity_mismatch') await context.discardPending()
    const secret = context.record?.secret
    if (method === 'token.refresh' && error.status === 401 && !secret?.workbuddyPendingRefresh &&
        (error.code === 'workbuddy_upstream' || error.code === 'refresh_token_expired' || !secret?.refreshToken ||
         (secret.refreshExpiresAt > 0 && secret.refreshExpiresAt <= Date.now()))) {
      error.signIn = 'expired'
    }
    throw error
  } finally {
    local.abort()
    for (const release of held.values()) await release()
    await http.dispose()
  }
}
