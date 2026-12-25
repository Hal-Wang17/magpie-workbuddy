import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { WorkBuddyPlugin } from '../src/index.mjs'
import {
  buildSummary,
  checkUpstream,
  compareVersions,
  diffWasmJson,
  notifyUpstreamOnce,
  parseAtomReleases,
  parseDiffFiles,
  parseUpstreamTags,
} from '../src/upstream-update.mjs'

const ATOM_019 = `
<feed>
  <entry>
    <id>tag:github.com,2008:Repository/1429624283/wasm-workbuddy-v0.1.9</id>
    <updated>2026-12-24T05:41:36Z</updated>
    <link rel="alternate" type="text/html" href="https://github.com/ProvidersPlugin/Agent2Providers/releases/tag/wasm-workbuddy-v0.1.9"/>
    <title>wasm-workbuddy-v0.1.9: ## 核心更新</title>
    <content type="html">&lt;ol&gt;
&lt;li&gt;修复：续期失败时精准区分是否已消耗刷新凭据。&lt;/li&gt;
&lt;li&gt;优化：结果不明场景继续保留防重放保护。&lt;/li&gt;
&lt;/ol&gt;
&lt;h2&gt;其他更新&lt;/h2&gt;
&lt;ol&gt;
&lt;li&gt;优化：缺少或过期的刷新凭据补齐标准过期错误码。&lt;/li&gt;
&lt;li&gt;版本：0.1.8 → 0.1.9&lt;/li&gt;
&lt;/ol&gt;</content>
  </entry>
  <entry>
    <id>tag:github.com,2008:Repository/1429624283/wasm-workbuddy-intl-v0.1.9</id>
    <link href="https://github.com/ProvidersPlugin/Agent2Providers/releases/tag/wasm-workbuddy-intl-v0.1.9"/>
    <content type="html">intl update</content>
  </entry>
  <entry>
    <id>tag:github.com,2008:Repository/1429624283/wasm-workbuddy-v0.1.10-beta.1</id>
    <link href="https://github.com/ProvidersPlugin/Agent2Providers/releases/tag/wasm-workbuddy-v0.1.10-beta.1"/>
    <content type="html">beta</content>
  </entry>
</feed>`

const ATOM_WITH_ID_ONLY = `
<feed>
  <entry>
    <id>tag:github.com,2008:Repository/1/wasm-workbuddy-v0.2.0</id>
    <title>wasm-workbuddy-v0.2.0</title>
    <content type="html">&lt;p&gt;仅通过 id 识别版本&lt;/p&gt;</content>
  </entry>
</feed>`

const DIFF_SAMPLE = `
diff --git a/wasm/workbuddy/Cargo.toml b/wasm/workbuddy/Cargo.toml
--- a/wasm/workbuddy/Cargo.toml
+++ b/wasm/workbuddy/Cargo.toml
diff --git a/wasm/workbuddy/src/session.rs b/wasm/workbuddy/src/session.rs
--- a/wasm/workbuddy/src/session.rs
+++ b/wasm/workbuddy/src/session.rs
diff --git a/wasm/workbuddy-intl/src/lib.rs b/wasm/workbuddy-intl/src/lib.rs
--- a/wasm/workbuddy-intl/src/lib.rs
+++ b/wasm/workbuddy-intl/src/lib.rs
diff --git a/wasm/antigravity/src/main.rs b/wasm/antigravity/src/main.rs
--- a/wasm/antigravity/src/main.rs
+++ b/wasm/antigravity/src/main.rs
diff --git a/wasm/Cargo.lock b/wasm/Cargo.lock
--- a/wasm/Cargo.lock
+++ b/wasm/Cargo.lock
diff --git a/wasm/sdk/src/host.rs b/wasm/sdk/src/host.rs
--- a/wasm/sdk/src/host.rs
+++ b/wasm/sdk/src/host.rs
`

async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wb-upstream-test-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  return dir
}

async function writeCore(dir, version = '0.1.8') {
  await fs.writeFile(path.join(dir, 'pack.json'), JSON.stringify({ version }))
  await fs.writeFile(path.join(dir, 'wasm.json'), JSON.stringify({
    abi: 1, verified: false, requires: ['http.v1'], origins: ['https://www.workbuddy.cn'], helpers: [],
  }))
}

function okResponse(body) {
  return { ok: true, status: 200, async text() { return body } }
}

test('compareVersions compares numeric semver parts, and parseUpstreamTags keeps only stable workbuddy tags', () => {
  assert.equal(compareVersions('0.1.10', '0.1.9'), 1)
  assert.equal(compareVersions('0.1.8', '0.1.9'), -1)
  assert.equal(compareVersions('0.1.9', '0.1.9'), 0)
  assert.equal(compareVersions('1.0.0', '0.99.99'), 1)

  const stdout = [
    'aaa111 refs/tags/wasm-workbuddy-v0.1.8',
    'aaa112 refs/tags/wasm-workbuddy-v0.1.10',
    'aaa113 refs/tags/wasm-workbuddy-v0.1.9',
    'aaa114 refs/tags/wasm-workbuddy-v0.1.9^{}',
    'aaa115 refs/tags/wasm-workbuddy-v0.2.0-beta.1',
    'aaa116 refs/tags/wasm-workbuddy-intl-v9.9.9',
    'aaa117 refs/tags/workbuddy-intl/wasm-workbuddy-v9.9.9',
    'aaa118 refs/tags/wasm-antigravity-v3.0.0',
  ].join('\n')
  assert.deepEqual(parseUpstreamTags(stdout), ['0.1.10', '0.1.9', '0.1.8'])
})

test('parseAtomReleases decodes escaped HTML, strips tags/headings/version lines, and filters intl/beta', () => {
  const releases = parseAtomReleases(ATOM_019)
  assert.equal(releases.length, 1)
  assert.equal(releases[0].version, '0.1.9')
  assert.deepEqual(releases[0].notes, [
    '修复：续期失败时精准区分是否已消耗刷新凭据。',
    '优化：结果不明场景继续保留防重放保护。',
    '优化：缺少或过期的刷新凭据补齐标准过期错误码。',
  ])
  for (const note of releases[0].notes) assert.doesNotMatch(note, /<[a-z]+>/i)

  const fallback = parseAtomReleases(ATOM_WITH_ID_ONLY)
  assert.equal(fallback.length, 1)
  assert.equal(fallback[0].version, '0.2.0')
  assert.equal(fallback[0].url, 'https://github.com/ProvidersPlugin/Agent2Providers/releases/tag/wasm-workbuddy-v0.2.0')
})

test('parseDiffFiles separates core, shared SDK/lock, other plugins, and workbuddy-intl', () => {
  const parsed = parseDiffFiles(DIFF_SAMPLE)
  assert.deepEqual(parsed.core, ['wasm/workbuddy/Cargo.toml', 'wasm/workbuddy/src/session.rs'])
  assert.deepEqual(parsed.shared, ['wasm/Cargo.lock', 'wasm/sdk/src/host.rs'])
  assert.equal(parsed.ignoredCount, 1)
  assert.equal(parsed.otherCount, 1)
  assert.ok(!parsed.shared.includes('wasm/antigravity/src/main.rs'))
})

test('diffWasmJson detects unchanged manifests and field/array changes', () => {
  const base = { abi: 1, verified: false, requires: ['http.v1'], origins: ['a'], helpers: ['h1'], memory_mib: 128, concurrency: 8 }
  assert.equal(diffWasmJson(base, JSON.stringify({ ...base, requires: ['http.v1'] })).changed, false)
  const changed = diffWasmJson(base, { ...base, verified: true, requires: ['http.v1', 'net.v2'], concurrency: 16 })
  assert.equal(changed.changed, true)
  assert.match(changed.summary, /verified/)
  assert.match(changed.summary, /net\.v2/)
  assert.match(changed.summary, /concurrency/)
})

test('checkUpstream falls back across git proxies with non-interactive flags and caches within TTL', async (t) => {
  const dir = await tempDir(t)
  await writeCore(dir, '0.1.8')
  const cacheFile = path.join(dir, 'upstream.json')
  const calls = []
  const execFileImpl = (cmd, args, opts, cb) => {
    calls.push({ cmd, args, opts })
    if (cmd === 'git' && args.includes('config')) {
      cb(null, 'http://127.0.0.1:17895\n', '')
      return
    }
    if (cmd === 'git' && args.includes('ls-remote')) {
      const proxyArg = args.find((a) => a.startsWith('http.proxy='))
      if (proxyArg === 'http.proxy=http://127.0.0.1:7897') {
        cb(new Error('connect timeout'), '', 'timeout')
        return
      }
      cb(null, 'abc refs/tags/wasm-workbuddy-v0.1.9\nabc refs/tags/wasm-workbuddy-v0.1.9^{}\nabc refs/tags/wasm-workbuddy-v0.2.0-beta.1\n', '')
      return
    }
    cb(new Error('unexpected command ' + cmd))
  }
  const fetchImpl = async (url) => {
    if (url.endsWith('/releases.atom')) return okResponse(ATOM_019)
    if (url.endsWith('.diff')) return okResponse(DIFF_SAMPLE)
    if (url.endsWith('/wasm.json')) return okResponse(JSON.stringify({ abi: 1, verified: false, requires: ['http.v1'], origins: ['https://www.workbuddy.cn'], helpers: [] }))
    throw new Error('unexpected url ' + url)
  }

  const baseOpts = { cacheFile, coreDir: dir, proxy: 'http://127.0.0.1:7897', execFileImpl, fetchImpl, now: () => 100_000 }
  const state = await checkUpstream({ ...baseOpts, force: true })
  assert.equal(state.ok, true)
  assert.equal(state.current, '0.1.8')
  assert.equal(state.latest, '0.1.9')
  assert.equal(state.updateAvailable, true)
  assert.equal(state.wasmJsonChanges.changed, false)
  assert.ok(state.notes.length >= 2)
  assert.ok(state.summary.length <= 296, `summary too long: ${state.summary.length}`)

  const lsCalls = calls.filter((c) => c.args.includes('ls-remote'))
  assert.ok(lsCalls.length >= 2)
  for (const c of lsCalls) {
    assert.ok(c.args.includes('credential.helper='))
    assert.ok(c.args.includes('core.askPass='))
    assert.equal(c.opts.env.GIT_TERMINAL_PROMPT, '0')
  }

  const before = calls.length
  const cached = await checkUpstream({ ...baseOpts, force: false })
  assert.equal(cached.cached, true)
  assert.equal(calls.length, before, 'TTL cache hit must not spawn processes')
})

test('fetchText uses init.proxy and falls back to the next proxy candidate when Atom is used', async (t) => {
  const dir = await tempDir(t)
  await writeCore(dir, '0.1.8')
  const seenProxies = []
  const fetchImpl = async (url, init) => {
    seenProxies.push(init?.proxy ?? null)
    if (init?.proxy === 'http://127.0.0.1:7897') throw new Error('proxy down')
    if (url.endsWith('/releases.atom')) return okResponse(ATOM_019)
    if (url.endsWith('.diff')) return okResponse('')
    if (url.endsWith('/wasm.json')) return okResponse('{"abi":1,"verified":false,"requires":["http.v1"],"origins":["https://www.workbuddy.cn"],"helpers":[]}')
    throw new Error('unexpected ' + url)
  }
  const execFileImpl = (cmd, args, _opts, cb) => {
    if (args.includes('ls-remote')) {
      cb(new Error('git blocked'), '', '')
      return
    }
    if (args.includes('config')) {
      cb(null, 'http://127.0.0.1:17895\n', '')
      return
    }
    cb(new Error('curl should not be needed when fetch succeeds'))
  }
  const state = await checkUpstream({
    cacheFile: path.join(dir, 'u.json'),
    coreDir: dir,
    proxy: 'http://127.0.0.1:7897',
    execFileImpl,
    fetchImpl,
    force: true,
  })
  assert.equal(state.ok, true)
  assert.equal(state.viaGit, false, 'falls back to Atom when git fails')
  assert.equal(state.latest, '0.1.9')
  assert.ok(seenProxies.includes('http://127.0.0.1:7897'))
  assert.ok(seenProxies.some((p) => p && p !== 'http://127.0.0.1:7897'))
})

test('offline check falls back to stale cache when available and returns ok:false without throwing otherwise', async (context) => {
  const dir = await tempDir(context)
  await writeCore(dir, '0.1.8')
  const cacheFile = path.join(dir, 'upstream.json')
  const failingOpts = {
    cacheFile,
    coreDir: dir,
    proxy: '',
    fetchImpl: async () => { throw new Error('offline') },
    execFileImpl: (_cmd, _args, _opts, cb) => cb(new Error('offline'), '', ''),
    force: true,
  }

  const cold = await checkUpstream(failingOpts)
  assert.equal(cold.ok, false)
  assert.equal(cold.stale, false)
  assert.equal(cold.updateAvailable, false)
  assert.equal(cold.latest, null)

  await fs.writeFile(cacheFile, JSON.stringify({
    ok: true, current: '0.1.8', latest: '0.1.9', updateAvailable: true, checkedAt: 1000,
    notes: [{ version: '0.1.9', text: '修复续期' }], diffFiles: parseDiffFiles(DIFF_SAMPLE),
    wasmJsonChanges: { changed: false }, compareUrl: 'https://github.com/x/y/compare/a...b',
  }))
  const warm = await checkUpstream(failingOpts)
  assert.equal(warm.ok, false)
  assert.equal(warm.stale, true)
  assert.equal(warm.latest, '0.1.9')
  assert.equal(warm.updateAvailable, true)
  assert.ok(warm.summary.length <= 296)
})

test('buildSummary stays under 296 chars with huge changelogs and preserves the full porting checklist', () => {
  const state = {
    current: '0.1.8',
    latest: '0.99.99',
    notes: Array.from({ length: 40 }, (_, i) => ({ version: '0.99.99', text: `超长更新说明第${i}条：` + '非常多的特性描述文字'.repeat(20) })),
    diffFiles: parseDiffFiles(DIFF_SAMPLE + '\ndiff --git a/wasm/workbuddy/src/token_refresh.rs b/wasm/workbuddy/src/token_refresh.rs\n'),
    wasmJsonChanges: { changed: true, summary: 'wasm.json 有变化：requires 新增 some.very.long.capability.name.v1 与 another.capability.v2' },
  }
  const summary = buildSummary(state)
  assert.ok(summary.length <= 296, `len=${summary.length}`)
  for (const needle of ['core/workbuddy.wasm', 'core/pack.json', 'src/abi.mjs', 'core/wasm.json', 'src/account.mjs', 'src/host.mjs', 'wasm.json']) {
    assert.ok(summary.includes(needle), `missing ${needle} in ${summary}`)
  }
  assert.doesNotMatch(summary, /已打开|卡片|点击/)
})

test('upstream-update module no longer exposes card action helpers', async () => {
  const mod = await import('../src/upstream-update.mjs')
  assert.equal(mod.upstreamCardAction, undefined)
  assert.equal(mod.upstreamActionResult, undefined)
  assert.equal(mod.getCachedOrRefresh, undefined)
})

test('notifyUpstreamOnce toasts once per version with porting notice and compare URL, and skips no-update or stale results', async (context) => {
  const dir = await tempDir(context)
  await writeCore(dir, '0.1.8')
  const cacheFile = path.join(dir, 'state', 'upstream.json')
  const toasts = []
  const client = { tui: { showToast: async (opts) => { toasts.push(opts.body); return { data: true } } } }
  let latestTag = 'wasm-workbuddy-v0.1.9'
  const opts = {
    cacheFile,
    coreDir: dir,
    proxy: '',
    force: true,
    execFileImpl: (_cmd, args, _o, cb) => {
      if (args.includes('ls-remote')) cb(null, `abc refs/tags/${latestTag}\n`, '')
      else cb(new Error('no git config'), '', '')
    },
    fetchImpl: async (url) => {
      if (url.endsWith('/releases.atom')) return okResponse(ATOM_019)
      return okResponse('{}')
    },
  }

  assert.equal(await notifyUpstreamOnce(client, opts), true)
  assert.equal(await notifyUpstreamOnce(client, opts), false)
  assert.equal(toasts.length, 1)
  assert.match(toasts[0].title, /0\.1\.9/)
  assert.match(toasts[0].message, /0\.1\.9/)
  assert.match(toasts[0].message, /尚未移植/)
  assert.ok(toasts[0].message.includes('https://github.com/ProvidersPlugin/Agent2Providers/compare/wasm-workbuddy-v0.1.8...wasm-workbuddy-v0.1.9'))
  assert.doesNotMatch(toasts[0].message, /卡片|点击|点「|已打开/)

  const notified = JSON.parse(await fs.readFile(path.join(path.dirname(cacheFile), 'upstream-notified.json'), 'utf8'))
  assert.equal(notified.version, '0.1.9')

  latestTag = 'wasm-workbuddy-v0.1.10'
  assert.equal((await checkUpstream(opts)).latest, '0.1.10')

  const offlineOpts = {
    ...opts,
    fetchImpl: async () => { throw new Error('offline') },
    execFileImpl: (_cmd, _args, _o, cb) => cb(new Error('offline'), '', ''),
  }
  assert.equal(await notifyUpstreamOnce(client, offlineOpts), false)
  assert.equal(toasts.length, 1)
  assert.equal(await notifyUpstreamOnce(client, opts), true)
  assert.equal(toasts.length, 2)
  assert.match(toasts[1].title, /0\.1\.10/)

  latestTag = 'wasm-workbuddy-v0.1.8'
  const upToDateDir = await tempDir(context)
  await writeCore(upToDateDir, '0.1.8')
  assert.equal(await notifyUpstreamOnce(client, { ...opts, cacheFile: path.join(upToDateDir, 'upstream.json') }), false)
  assert.equal(toasts.length, 2)

  latestTag = 'wasm-workbuddy-v0.1.11'
  const badClient = { tui: { showToast: async () => { throw new Error('toast broken') } } }
  assert.equal(await notifyUpstreamOnce(badClient, { ...opts, cacheFile: path.join(upToDateDir, 'bad.json'), force: true }), false)
  assert.equal(await notifyUpstreamOnce({}, opts), false)
})

test('WorkBuddyPlugin rejects legacy upstream-update action before auth or upstream checks', async () => {
  let notifyCalls = 0
  let getAuthCalls = 0
  const upstreamMock = {
    notifyUpstreamOnce: async () => { notifyCalls++; return true },
    checkUpstream: async () => { throw new Error('must not check upstream') },
  }
  const plugin = await WorkBuddyPlugin({ upstream: upstreamMock })
  const getAuth = async () => { getAuthCalls++; return {} }

  await assert.rejects(plugin.auth.action(getAuth, null, { id: 'upstream-update' }), /不支持的 WorkBuddy 操作/)
  await assert.rejects(plugin.auth.action(getAuth, null, { id: 'unknown-op' }), /不支持的 WorkBuddy 操作/)
  assert.equal(getAuthCalls, 0)
  assert.equal(notifyCalls, 0)
})

test('WorkBuddyPlugin usage keeps personal reward actions without upstream checks and omits enterprise actions', async (context) => {
  const fetchedUrls = []
  context.mock.method(globalThis, 'fetch', async (url) => {
    const href = String(url)
    fetchedUrls.push(href)
    if (href.includes('claim-gift')) return Response.json({ code: 0, msg: 'ok', data: { success: true, credit: '+100积分' } })
    return Response.json({ code: 0, msg: 'ok', data: { Accounts: [] } })
  })

  let notifyCalls = 0
  const upstreamMock = {
    notifyUpstreamOnce: async () => { notifyCalls++; return true },
  }
  const plugin = await WorkBuddyPlugin({ upstream: upstreamMock })
  const authFor = (identity, extra = {}) => async () => ({
    type: 'oauth', access: 'a', refresh: 'r', expires: Date.now() + 3600_000,
    workbuddyCN: { identity, public: { name: 'tester' }, details: { uid: identity, accessToken: 'a', ...extra } },
  })

  const personalAuth = authFor('demo-personal')
  const personalCard = await plugin.auth.usage(personalAuth, null, {})
  assert.ok(Array.isArray(personalCard.actions))
  assert.ok(personalCard.actions.length <= 4)
  const actionIds = personalCard.actions.map((item) => item.id)
  assert.ok(actionIds.includes('gift'))
  assert.ok(!actionIds.includes('upstream-update'))
  for (const item of personalCard.actions) {
    assert.equal(typeof item.label, 'string')
    assert.equal(typeof item.confirm, 'string')
  }

  const claimResult = await plugin.auth.action(personalAuth, null, { id: 'gift' })
  assert.equal(typeof claimResult.message, 'string')
  assert.ok(claimResult.message.length > 0)

  const enterpriseCard = await plugin.auth.usage(authFor('demo-enterprise', { enterpriseId: 'ent-1' }), null, {})
  assert.equal(enterpriseCard.actions, undefined)

  assert.ok(fetchedUrls.length >= 3)
  assert.ok(fetchedUrls.every((href) => !href.includes('github.com')))
  assert.equal(notifyCalls, 0)

  const plain = await WorkBuddyPlugin()
  assert.equal(plain.auth.provider, 'workbuddy')
})

test('WorkBuddyPlugin schedules one background check only when client.tui.showToast exists', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let notified = 0
  const client = { tui: { showToast: async () => ({}) } }
  await WorkBuddyPlugin({
    client,
    upstream: {
      notifyUpstreamOnce: async () => { notified++ },
    },
  })
  assert.equal(notified, 0)
  t.mock.timers.tick(1600)
  await new Promise((r) => setImmediate(r))
  assert.equal(notified, 1)

  await WorkBuddyPlugin({
    upstream: {
      notifyUpstreamOnce: async () => { notified += 100 },
    },
  })
  t.mock.timers.tick(5000)
  assert.equal(notified, 1)
})
