import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { WorkBuddyPlugin } from '../src/index.mjs'
import { run } from '../src/host.mjs'
import { DESKTOP_HELPER, desktopAuthDir, nativeCall, readDesktopCredentials } from '../src/desktop.mjs'
import { importCredentials } from '../src/login.mjs'
import { toLogin } from '../src/account.mjs'

function sampleCredentials({ uid = 'wb-user-1', refreshToken = 'sample-refresh-1', overrides = {} } = {}) {
  const expiresAt = Date.now() + 3_600_000
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')
  const body = Buffer.from(JSON.stringify({ sub: uid, exp: Math.floor(expiresAt / 1000) })).toString('base64url')
  return JSON.stringify({
    uid,
    accessToken: `${header}.${body}.signature`,
    ...(refreshToken ? { refreshToken } : {}),
    expiresAt,
    edition: 'cn',
    ...overrides,
  })
}

function mockProfileFetch(t, responder) {
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const entry = { url: String(url), method: init.method || 'GET', headers: init.headers || {} }
    calls.push(entry)
    if (responder) return responder(entry)
    return Response.json({ code: 0, data: { uid: entry.headers['X-User-Id'], nickname: '小明', enterpriseId: '' } })
  }
  t.after(() => { globalThis.fetch = original })
  return calls
}

function makeAuthDir(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-auth-test-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return path.join(root, 'CodeBuddyExtension', 'Data', 'Public', 'auth')
}

test('exposes the three login methods with Magpie-compatible contracts', async t => {
  mockProfileFetch(t)
  const plugin = await WorkBuddyPlugin()
  const methods = plugin.auth.methods
  assert.deepEqual(methods.map(m => m.labels?.zh), ['网页登录', '导入本机登录态', '导入凭据文件'])
  assert.equal(methods[0].type, 'oauth')
  assert.equal(methods[1].type, 'api')
  assert.equal(methods[1].keyless, true)
  assert.deepEqual(methods[1].prompts, [])
  assert.equal(methods[2].type, 'api')
  assert.equal(methods[2].prompts[0].type, 'password')
  assert.equal(methods[2].prompts[0].key, 'credentialText')
  assert.ok(plugin.auth.importFrom)
  assert.equal(plugin.auth.importFroms.zh, plugin.auth.importFrom)
  assert.equal(typeof plugin.auth.import, 'function')
})

test('desktop import reads the official path through WASM native.call and never calls token refresh', async t => {
  const calls = mockProfileFetch(t)
  const authDir = makeAuthDir(t)
  fs.mkdirSync(authDir, { recursive: true })
  const text = sampleCredentials()
  fs.writeFileSync(path.join(authDir, 'workbuddy-desktop.info'), text)
  const previousLocalAppData = process.env.LOCALAPPDATA
  process.env.LOCALAPPDATA = path.dirname(path.dirname(path.dirname(path.dirname(authDir))))
  t.after(() => {
    if (previousLocalAppData === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = previousLocalAppData
  })

  const plugin = await WorkBuddyPlugin()
  const result = await run('account.normalize', { source: { kind: 'desktop' } }, { flow: 'desktop-test' })
  assert.ok(result.secret.accessToken)
  // Also exercise nativeCall directly for strict helper / path checks.
  const snap = nativeCall({ helper: DESKTOP_HELPER, operation: 'read', payload: {} }, { dir: authDir })
  const projected = JSON.parse(snap.content)
  assert.equal(projected.auth.accessToken, JSON.parse(text).accessToken)
  assert.equal(projected.auth.refreshToken, JSON.parse(text).refreshToken)
  assert.equal(projected.account.uid, 'wb-user-1')
  assert.match(snap.sourceId, /^[0-9a-f]{64}$/)
  assert.match(snap.sourceRevision, /^[0-9a-f]{64}$/)
  assert.throws(() => nativeCall({ helper: 'other', operation: 'read', payload: {} }, { dir: authDir }))
  assert.throws(() => nativeCall({ helper: DESKTOP_HELPER, operation: 'write', payload: {} }, { dir: authDir }))
  assert.throws(() => nativeCall({ helper: DESKTOP_HELPER, operation: 'read', payload: { path: '/tmp/x' } }, { dir: authDir }))

  const login = await plugin.auth.methods[1].authorize({}, {})
  assert.equal(login.type, 'success')
  assert.equal(login.uid, 'wb-user-1')
  assert.equal(login.refresh, 'sample-refresh-1')
  assert.ok(login.access)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].method, 'GET')
  assert.ok(calls[0].url.endsWith('/v2/plugin/account'))
  assert.ok(calls.every(c => !c.url.includes('token/refresh')))
})

test('desktop snapshot honors logged-out marker, strict backups, size limits and rejects symlinks', t => {
  const dir = path.join(makeAuthDir(t), 'auth')
  fs.mkdirSync(dir, { recursive: true })
  const text = sampleCredentials()
  fs.writeFileSync(path.join(dir, 'workbuddy-desktop.2026-12-20T10-00-00.000Z.1.11111111-1111-4111-8111-111111111111.info'), '{"uid":"old"}')
  fs.writeFileSync(path.join(dir, 'workbuddy-desktop.2026-12-21T10-00-00.000Z.2.22222222-2222-4222-8222-222222222222.info'), '{"uid":"new"}')
  fs.writeFileSync(path.join(dir, 'workbuddy-desktop.2026-12-22T10-00-00-000Z.4242.0b7f.info'), '{"uid":"latest-short-id"}')
  // International (-ai) or non-conforming backup names must never be picked.
  fs.writeFileSync(path.join(dir, 'workbuddy-desktop-ai.info'), '{"uid":"intl"}')
  fs.writeFileSync(path.join(dir, 'workbuddy-desktop.evil.info'), '{"uid":"evil"}')
  assert.equal(JSON.parse(readDesktopCredentials({ dir }).content).account.uid, 'latest-short-id')

  fs.writeFileSync(path.join(dir, 'workbuddy-desktop.info'), text)
  assert.equal(JSON.parse(readDesktopCredentials({ dir }).content).account.uid, 'wb-user-1')
  fs.writeFileSync(path.join(dir, 'workbuddy-desktop.info.logged-out'), '')
  assert.throws(() => readDesktopCredentials({ dir }), /登出/)
  fs.rmSync(path.join(dir, 'workbuddy-desktop.info.logged-out'))
  fs.rmSync(path.join(dir, 'workbuddy-desktop.info'))

  fs.writeFileSync(path.join(dir, 'workbuddy-desktop.info'), 'x'.repeat(262145))
  assert.throws(() => readDesktopCredentials({ dir }), /大小/)
  fs.rmSync(path.join(dir, 'workbuddy-desktop.info'))
  const outside = path.join(path.dirname(dir), 'outside.info')
  fs.writeFileSync(outside, text)
  try {
    fs.symlinkSync(outside, path.join(dir, 'workbuddy-desktop.info'))
    assert.throws(() => readDesktopCredentials({ dir }), /普通文件|符号链接|ELOOP/)
  } catch (error) {
    if (error?.code !== 'EPERM') throw error
  }
  assert.throws(() => readDesktopCredentials({ dir: path.join(path.dirname(dir), 'missing') }), /ENOENT|未找到/)
})

test('desktop snapshot rejects a Windows directory junction', { skip: process.platform !== 'win32' }, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-junction-test-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const outside = path.join(root, 'outside')
  const linked = path.join(root, 'linked')
  fs.mkdirSync(outside, { recursive: true })
  fs.writeFileSync(path.join(outside, 'workbuddy-desktop.info'), sampleCredentials())
  fs.symlinkSync(outside, linked, 'junction')
  assert.throws(() => readDesktopCredentials({ dir: linked }), /符号链接/)
})

test('desktopAuthDir uses platform-specific fixed locations', () => {
  assert.match(desktopAuthDir({ platform: 'win32', env: { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, homedir: () => 'C:\\Users\\u' }),
    /CodeBuddyExtension[\\/]Data[\\/]Public[\\/]auth$/)
  assert.ok(desktopAuthDir({ platform: 'darwin', env: {}, homedir: () => '/Users/u' }).startsWith('/Users/u/Library/Application Support/'))
  assert.ok(desktopAuthDir({ platform: 'linux', env: {}, homedir: () => '/home/u' }).startsWith('/home/u/.local/share/'))
})

test('credential method and file import validate CN edition, shape, encryption and account identity', async t => {
  const calls = mockProfileFetch(t, entry => {
    const uid = entry.headers['X-User-Id']
    if (uid === 'bad-token') return Response.json({ code: 401, message: 'unauthorized' }, { status: 401 })
    return Response.json({ code: 0, data: { uid, nickname: '昵称' } })
  })
  const plugin = await WorkBuddyPlugin()
  const good = sampleCredentials()

  const viaMethod = await plugin.auth.methods[2].authorize({ credentialText: good }, {})
  assert.equal(viaMethod.type, 'success')
  assert.equal(viaMethod.workbuddyCN.public.nickname || viaMethod.workbuddyCN.details.nickname, '昵称')

  for (const bad of [
    '',
    '[]',
    'not json',
    sampleCredentials({ overrides: { edition: 'intl' } }),
    sampleCredentials({ overrides: { domain: 'www.workbuddy.ai' } }),
    JSON.stringify({ uid: 'wb-user-1', accessToken: { $wbEncrypted: 'cipher' } }),
    sampleCredentials({ uid: 'bad-token' }),
  ]) {
    const result = await plugin.auth.methods[2].authorize({ credentialText: bad }, {})
    assert.equal(result.type, 'failed', `expected failure for ${bad.slice(0, 40)}`)
    assert.ok(result.error)
  }

  const results = await plugin.auth.import([good, '{"edition":"intl","accessToken":"x"}', '   '], {})
  assert.equal(results.length, 2)
  assert.equal(results[0].type, 'success')
  assert.equal(results[1].type, 'failed')
  assert.ok(calls.every(c => c.url === 'https://www.workbuddy.cn/v2/plugin/account' && c.method === 'GET'))
})

test('importCredentials rejects enterprise mismatch and refresh handles accounts without refresh tokens', async t => {
  mockProfileFetch(t, entry => Response.json({ code: 0, data: { uid: entry.headers['X-User-Id'], enterpriseId: 'ent-other' } }))
  await assert.rejects(
    importCredentials(run, toLogin, { kind: 'file_text', content: sampleCredentials({ overrides: { enterpriseId: 'ent-mine' } }) }),
    /企业不一致/,
  )

  const plugin = await WorkBuddyPlugin()
  const base = {
    type: 'oauth', access: 'tok', refresh: '', expires: Date.now() + 3_600_000,
    workbuddyCN: { identity: 'user-wb-user-1', public: {}, details: { uid: 'wb-user-1' } },
  }
  assert.equal(await plugin.auth.refresh(base), base)
  await assert.rejects(plugin.auth.refresh({ ...base, expires: Date.now() - 1000 }), error => {
    assert.equal(error.status, 401)
    assert.equal(error.signIn, 'expired')
    return true
  })
})

test('desktop projection excludes other accounts and fills only missing flat auth fields', t => {
  const dir = makeAuthDir(t)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'workbuddy-desktop.info'), JSON.stringify({
    edition: 'cn',
    account: { uid: 'wb-user-1', unknown: 'discard' },
    auth: { accessToken: 'nested-access', refreshToken: '   ', domain: 'www.workbuddy.cn' },
    accessToken: 'flat-must-not-override',
    refreshToken: 'flat-refresh',
    accounts: [{ uid: 'other', accessToken: 'other-access' }],
    allAccounts: [{ uid: 'third', accessToken: 'third-access' }],
  }))
  const snapshot = JSON.parse(readDesktopCredentials({ dir }).content)
  assert.equal(snapshot.auth.accessToken, 'nested-access')
  assert.equal(snapshot.auth.refreshToken, 'flat-refresh')
  assert.equal(snapshot.account.uid, 'wb-user-1')
  assert.equal(snapshot.account.unknown, undefined)
  assert.equal(snapshot.accounts, undefined)
  assert.equal(snapshot.allAccounts, undefined)
  assert.ok(!snapshot.content?.includes('other-access'))
})

test('expired renewable imports skip verification and retain the original refresh token', async t => {
  const calls = mockProfileFetch(t)
  const plugin = await WorkBuddyPlugin()
  const content = sampleCredentials({ overrides: { expiresAt: Date.now() - 1000 } })
  const parsed = JSON.parse(content)
  const payload = Buffer.from(JSON.stringify({ sub: parsed.uid, exp: Math.floor((Date.now() - 1000) / 1000) })).toString('base64url')
  parsed.accessToken = `header.${payload}.signature`
  const result = await plugin.auth.methods[2].authorize({ credentialText: JSON.stringify(parsed) }, {})
  assert.equal(result.type, 'success')
  assert.equal(result.refresh, 'sample-refresh-1')
  assert.equal(calls.length, 0)
  const expired = await plugin.auth.methods[2].authorize({ credentialText: JSON.stringify({ ...parsed, refreshToken: undefined }) }, {})
  assert.equal(expired.type, 'failed')
})
