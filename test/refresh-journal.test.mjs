import assert from 'node:assert/strict'
import test from 'node:test'
import { WorkBuddyPlugin } from '../src/index.mjs'

const REFRESH_URL = 'https://www.workbuddy.cn/v2/plugin/auth/token/refresh'
const ACCOUNT_URL = 'https://www.workbuddy.cn/v2/plugin/account'
let sequence = 0

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function tokenBundle(tag) {
  return {
    accessToken: `at-new-${tag}-${Date.now()}`,
    refreshToken: `rt-new-${tag}-${Date.now()}`,
    expiresAt: Date.now() + 7_200_000,
    refreshExpiresAt: Date.now() + 172_800_000
  }
}

async function harness(t, respond, tweak) {
  const uid = `journal-user-${++sequence}`
  let stored = {
    type: 'oauth',
    access: `at-old-${uid}`,
    refresh: `rt-old-${uid}`,
    expires: Date.now() + 3_600_000,
    workbuddyCN: {
      identity: `identity-${uid}`,
      public: { uid, name: `tester-${uid}` },
      details: {
        uid,
        endpoint: 'https://www.workbuddy.cn',
        expiresAt: Date.now() + 3_600_000,
        refreshExpiresAt: Date.now() + 86_400_000
      }
    }
  }
  tweak?.(stored)
  const client = {
    auth: {
      lock: async (_options, fn) => fn(structuredClone(stored)),
      set: async ({ path, body }) => {
        assert.deepEqual(path, { id: 'workbuddy' })
        stored = structuredClone(body)
      }
    }
  }
  const hooks = await WorkBuddyPlugin({ client })
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const target = String(url)
    assert.ok(target === REFRESH_URL || target === ACCOUNT_URL, `unexpected request: ${target}`)
    const method = (init.method || 'GET').toUpperCase()
    const headers = new Headers(init.headers)
    calls.push({ url: target, method, headers })
    return respond({ url: target, method, headers, uid, calls })
  })

  async function renew() {
    const was = structuredClone(stored)
    const got = await hooks.auth.refresh(JSON.parse(JSON.stringify(was)), 'workbuddy')
    const { type: _type, ...fields } = got
    stored = { ...was, ...fields, type: 'oauth' }
    return stored
  }

  return {
    renew,
    uid,
    stored: () => structuredClone(stored),
    journalValue: () => structuredClone(stored.workbuddyCN?.refreshJournal?.value ?? null),
    pending: () => structuredClone(stored.workbuddyCN?.details?.workbuddyPendingRefresh ?? null),
    refreshPosts: () => calls.filter(call => call.url === REFRESH_URL),
    accountGets: () => calls.filter(call => call.url === ACCOUNT_URL)
  }
}

test('refresh 401 releases journal, marks sign-in expired, and retry can refresh', async t => {
  const tokens = tokenBundle('after-401')
  let refreshAttempts = 0
  const h = await harness(t, ({ url, uid }) => {
    if (url === REFRESH_URL) {
      refreshAttempts++
      return refreshAttempts === 1
        ? json({ code: 401, msg: 'refresh token rejected' }, 401)
        : json({ code: 0, data: tokens })
    }
    return json({ code: 0, data: { uid } })
  })

  await assert.rejects(h.renew(), error => {
    assert.equal(error.status, 401)
    assert.equal(error.code, 'workbuddy_upstream')
    assert.equal(error.signIn, 'expired')
    return true
  })
  assert.equal(h.journalValue(), null)
  assert.equal(h.refreshPosts().length, 1)
  assert.notEqual(h.refreshPosts()[0].headers.get('x-refresh-token'), null)

  const saved = await h.renew()
  assert.equal(saved.access, tokens.accessToken)
  assert.equal(saved.refresh, tokens.refreshToken)
  assert.equal(h.refreshPosts().length, 2)
  assert.equal(h.journalValue(), null)
  assert.equal(h.stored().workbuddyCN.refreshJournal, undefined)
  assert.equal(h.pending(), null)
})

test('refresh 403 releases journal without expiring sign-in and allows retry', async t => {
  const tokens = tokenBundle('after-403')
  let refreshAttempts = 0
  const h = await harness(t, ({ url, uid }) => {
    if (url === REFRESH_URL) {
      refreshAttempts++
      return refreshAttempts === 1
        ? json({ code: 403, msg: 'forbidden' }, 403)
        : json({ code: 0, data: tokens })
    }
    return json({ code: 0, data: { uid } })
  })

  await assert.rejects(h.renew(), error => {
    assert.equal(error.status, 403)
    assert.equal(error.code, 'workbuddy_upstream')
    assert.equal(error.signIn, undefined)
    return true
  })
  assert.equal(h.journalValue(), null)

  const saved = await h.renew()
  assert.equal(saved.access, tokens.accessToken)
  assert.equal(saved.refresh, tokens.refreshToken)
  assert.equal(h.refreshPosts().length, 2)
})

test('uncertain network failures during refresh keep submitted journal and block replay', async t => {
  const scenarios = [
    { name: 'connection failure', makeError: () => new TypeError('fetch failed'), status: 502, code: undefined },
    {
      name: 'request timeout',
      makeError: () => Object.assign(new Error('request timed out'), { name: 'TimeoutError' }),
      status: 504,
      code: 'timeout'
    }
  ]
  for (const scenario of scenarios) {
    await t.test(scenario.name, async t => {
      const tokens = tokenBundle('unreachable')
      const h = await harness(t, ({ url, uid }) => {
        if (url === REFRESH_URL) {
          if (h.refreshPosts().length === 1) throw scenario.makeError()
          return json({ code: 0, data: tokens })
        }
        return json({ code: 0, data: { uid } })
      })
      const oldAccess = h.stored().access
      const oldRefresh = h.stored().refresh

      await assert.rejects(h.renew(), error => {
        assert.equal(error.status, scenario.status)
        assert.equal(error.code, scenario.code)
        return true
      })
      assert.equal(h.journalValue()?.phase, 'submitted')
      assert.equal(h.refreshPosts().length, 1)
      assert.equal(h.accountGets().length, 0)

      await assert.rejects(h.renew(), error => {
        assert.equal(error.status, 409)
        assert.equal(error.code, 'refresh_outcome_uncertain')
        return true
      })
      assert.equal(h.refreshPosts().length, 1)
      assert.equal(h.accountGets().length, 0)
      assert.equal(h.stored().access, oldAccess)
      assert.equal(h.stored().refresh, oldRefresh)
      assert.equal(h.journalValue()?.phase, 'submitted')
    })
  }
})

test('200 responses without fresh credentials keep submitted journal and block replay', async t => {
  const cases = [
    { name: 'missing access token', makeBody: () => ({ code: 0, data: {} }) },
    {
      name: 'unchanged access token',
      makeBody: ({ oldAccess }) => ({ code: 0, data: { accessToken: oldAccess, refreshToken: 'rt-unused' } })
    }
  ]
  for (const item of cases) {
    await t.test(item.name, async t => {
      let oldAccess = ''
      const h = await harness(t, ({ url, uid }) => {
        if (url === REFRESH_URL) return json(item.makeBody({ oldAccess }))
        return json({ code: 0, data: { uid } })
      })
      oldAccess = h.stored().access

      await assert.rejects(h.renew(), error => {
        assert.equal(error.status, 502)
        assert.match(error.message, /未返回新的访问凭据/)
        return true
      })
      assert.equal(h.journalValue()?.phase, 'submitted')

      await assert.rejects(h.renew(), error => {
        assert.equal(error.status, 409)
        assert.equal(error.code, 'refresh_outcome_uncertain')
        return true
      })
      assert.equal(h.refreshPosts().length, 1)
      assert.equal(h.accountGets().length, 0)
    })
  }
})

test('explicit upstream failure codes and 404 release journal so retry can refresh', async t => {
  const scenarios = [
    {
      name: 'business error code in HTTP 200',
      response: () => json({ code: 19999, msg: 'temporarily busy' }, 200),
      status: 502,
      code: 'workbuddy_upstream'
    },
    { name: 'HTTP 404', response: () => json({ msg: 'not found' }, 404), status: 404, code: undefined }
  ]
  for (const scenario of scenarios) {
    await t.test(scenario.name, async t => {
      const tokens = tokenBundle('released')
      let refreshAttempts = 0
      const h = await harness(t, ({ url, uid }) => {
        if (url === REFRESH_URL) {
          refreshAttempts++
          return refreshAttempts === 1 ? scenario.response() : json({ code: 0, data: tokens })
        }
        return json({ code: 0, data: { uid } })
      })

      await assert.rejects(h.renew(), error => {
        assert.equal(error.status, scenario.status)
        assert.equal(error.code, scenario.code)
        return true
      })
      assert.equal(h.journalValue(), null)

      const saved = await h.renew()
      assert.equal(saved.access, tokens.accessToken)
      assert.equal(saved.refresh, tokens.refreshToken)
      assert.equal(h.refreshPosts().length, 2)
    })
  }
})

test('expired local refresh token returns refresh_token_expired without network or journal write', async t => {
  const h = await harness(t, () => {
    throw new Error('fetch must not be called')
  }, stored => {
    const past = Date.now() - 10_000
    stored.expires = past
    stored.workbuddyCN.details.expiresAt = past
    stored.workbuddyCN.details.refreshExpiresAt = past
  })

  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(h.renew(), error => {
      assert.equal(error.status, 401)
      assert.equal(error.code, 'refresh_token_expired')
      assert.equal(error.signIn, 'expired')
      return true
    })
  }
  assert.equal(h.refreshPosts().length, 0)
  assert.equal(h.accountGets().length, 0)
  assert.equal(h.journalValue(), null)
})

test('consecutive successful renewals persist rotated tokens and leave no journal residue', async t => {
  const bundles = [tokenBundle('first'), tokenBundle('second'), tokenBundle('third')]
  const seenTokens = []
  const h = await harness(t, ({ url, uid, headers }) => {
    if (url === REFRESH_URL) {
      seenTokens.push(headers.get('x-refresh-token'))
      return json({ code: 0, data: bundles[seenTokens.length - 1] })
    }
    return json({ code: 0, data: { uid } })
  })
  let expectedPreviousRefresh = h.stored().refresh

  for (const bundle of bundles) {
    const saved = await h.renew()
    assert.equal(saved.access, bundle.accessToken)
    assert.equal(saved.refresh, bundle.refreshToken)
    assert.equal(Number(saved.expires), bundle.expiresAt)
    assert.equal(h.stored().workbuddyCN.details.workbuddyPendingRefresh, undefined)
    assert.equal(h.stored().workbuddyCN.refreshJournal, undefined)
    assert.equal(h.pending(), null)
    assert.equal(h.journalValue(), null)
    assert.equal(seenTokens.at(-1), expectedPreviousRefresh)
    expectedPreviousRefresh = bundle.refreshToken
  }
  assert.equal(h.refreshPosts().length, 3)
  assert.equal(h.accountGets().length, 3)
})

test('pending credential survives account verification failure and resumes without new refresh POST', async t => {
  const tokens = tokenBundle('pending-resume')
  let accountAttempts = 0
  const h = await harness(t, ({ url, uid, headers }) => {
    if (url === REFRESH_URL) return json({ code: 0, data: tokens })
    accountAttempts++
    if (accountAttempts === 1) throw new TypeError('account endpoint unreachable')
    assert.equal(headers.get('authorization'), `Bearer ${tokens.accessToken}`)
    return json({ code: 0, data: { uid } })
  })
  const oldAccess = h.stored().access
  const oldRefresh = h.stored().refresh

  await assert.rejects(h.renew(), error => {
    assert.equal(error.status, 502)
    return true
  })
  assert.equal(h.refreshPosts().length, 1)
  assert.equal(h.accountGets().length, 1)
  assert.equal(h.stored().access, oldAccess)
  assert.equal(h.stored().refresh, oldRefresh)
  assert.ok(h.pending(), 'pending refresh credentials must be persisted on disk')
  assert.ok(JSON.stringify(h.pending()).includes(tokens.accessToken))

  const saved = await h.renew()
  assert.equal(h.refreshPosts().length, 1)
  assert.equal(h.accountGets().length, 2)
  assert.equal(saved.access, tokens.accessToken)
  assert.equal(saved.refresh, tokens.refreshToken)
  assert.equal(h.stored().workbuddyCN.details.workbuddyPendingRefresh, undefined)
  assert.equal(h.stored().workbuddyCN.refreshJournal, undefined)
  assert.equal(h.pending(), null)
})

test('account identity mismatch discards pending credentials and keeps original tokens', async t => {
  const tokens = tokenBundle('mismatch')
  const h = await harness(t, ({ url }) => {
    if (url === REFRESH_URL) return json({ code: 0, data: tokens })
    return json({ code: 0, data: { uid: 'a-different-account' } })
  })
  const oldAccess = h.stored().access
  const oldRefresh = h.stored().refresh

  await assert.rejects(h.renew(), error => {
    assert.equal(error.status, 409)
    assert.equal(error.code, 'refresh_identity_mismatch')
    return true
  })
  assert.equal(h.refreshPosts().length, 1)
  assert.equal(h.accountGets().length, 1)
  assert.equal(h.pending(), null)
  assert.equal(h.stored().workbuddyCN.details.workbuddyPendingRefresh, undefined)
  assert.equal(h.stored().access, oldAccess)
  assert.equal(h.stored().refresh, oldRefresh)
})
