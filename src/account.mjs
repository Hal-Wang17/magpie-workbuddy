import { isDeepStrictEqual } from 'node:util'
import { AsyncResource } from 'node:async_hooks'

const path = { id: 'workbuddy' }

export function toAuth(record) {
  const { accessToken, refreshToken, ...details } = record.secret
  if (!accessToken || !details.uid || !record.identity) throw new Error('WorkBuddy 授权结果缺少账号信息')
  return {
    type: 'oauth', access: accessToken, refresh: refreshToken ?? '', expires: Number(details.expiresAt) || 0,
    workbuddyCN: { identity: record.identity, public: record.public, details }
  }
}

export function recordOf(auth) {
  const info = auth?.workbuddyCN
  if (!info?.identity || !info.details?.uid || !auth.access) {
    throw Object.assign(new Error('请先登录或导入 WorkBuddy国内版账号'), { status: 401 })
  }
  const secret = { ...info.details, accessToken: auth.access }
  if (auth.refresh) secret.refreshToken = auth.refresh
  return { identity: info.identity, public: info.public, secret, desktop: false }
}

function sameIdentity(left, right) {
  return Boolean(left?.uid && right?.uid) && ['uid', 'enterpriseId', 'oneidAccountId'].every(
    key => String(left[key] ?? '') === String(right[key] ?? ''))
}

export function sameAccount(left, right) {
  return sameIdentity(left?.workbuddyCN?.details, right?.workbuddyCN?.details)
}

export function toLogin(record) {
  const accountId = record.public?.name || record.public?.nickname || record.identity
  return { ...toAuth(record), type: 'success', uid: record.secret.uid, accountId }
}

export function accountContext(client, auth, signal, refreshing = false) {
  const context = { signal, record: recordOf(auth) }
  const canLock = client?.auth?.lock && client.auth.set
  let journal = auth.workbuddyCN.refreshJournal
  let withStored = lock

  async function lock(callback) {
    if (!canLock) throw new Error('需要支持账号锁的 Magpie 版本')
    let called = false
    const result = await client.auth.lock({ path }, stored => {
      called = true
      const current = recordOf(stored)
      if (current.identity !== context.record.identity || !sameIdentity(context.record.secret, current.secret)) {
        throw new Error('登录的 WorkBuddy 账号已切换')
      }
      return callback(stored, current)
    })
    if (!called) throw new Error('请升级 Magpie 以支持账号锁')
    return result
  }

  if (canLock) context.acquire = async active => {
    const acquired = Promise.withResolvers()
    const released = Promise.withResolvers()
    const held = lock(async (stored, current) => {
      active.throwIfAborted()
      context.record = current
      journal = stored.workbuddyCN.refreshJournal
      withStored = AsyncResource.bind(lock)
      active.addEventListener('abort', released.resolve, { once: true })
      acquired.resolve(() => {
        released.resolve()
        return held
      })
      await released.promise
      active.removeEventListener('abort', released.resolve)
      withStored = lock
    })
    held.catch(acquired.reject)
    return acquired.promise
  }

  context.journal = async (input, write) => {
    const revision = journal?.revision ?? 0
    const schema = journal?.schema ?? input.schema
    if (!write) return { schema, revision, value: journal?.value ?? null, compatible: schema === input.schema }
    if (input.revision !== revision || input.schema !== schema) return { updated: false }
    const next = { schema, revision: revision + 1, value: input.value }
    if (input.value === null || input.value?.phase === 'submitted') {
      const saved = await withStored(async (stored, current) => {
        if (!isDeepStrictEqual(current.secret, context.record.secret) ||
            !isDeepStrictEqual(stored.workbuddyCN.refreshJournal, journal)) return false
        const workbuddyCN = { ...stored.workbuddyCN, refreshJournal: next }
        await client.auth.set({ path, body: { ...stored, workbuddyCN } })
        return true
      })
      if (!saved) return { updated: false }
    }
    journal = next
    return { updated: true }
  }

  async function save({ expect, secret, public: profile }, discard = false) {
    const before = context.record
    if (!isDeepStrictEqual(before.secret, expect)) return { updated: false }
    if (!sameIdentity(before.secret, secret)) {
      throw new Error('更新授权时账号身份发生变化')
    }
    return withStored(async (stored, current) => {
      if (!isDeepStrictEqual(current.secret, expect)) {
        context.record = current
        return { updated: false }
      }
      if (discard || secret.workbuddyPendingRefresh) {
        const details = { ...stored.workbuddyCN.details }
        if (discard) delete details.workbuddyPendingRefresh
        else details.workbuddyPendingRefresh = secret.workbuddyPendingRefresh
        const body = { ...stored, workbuddyCN: { ...stored.workbuddyCN, details } }
        await client.auth.set({ path, body })
        context.record = recordOf(body)
      } else {
        const next = { ...before, secret, public: profile }
        if (!refreshing) await client.auth.set({ path, body: { ...stored, ...toAuth(next) } })
        context.record = next
      }
      return { updated: true }
    })
  }
  context.update = save
  context.discardPending = async () => {
    const { secret } = context.record
    if (secret.workbuddyPendingRefresh) await save({ expect: secret, secret }, true)
  }
  return context
}
