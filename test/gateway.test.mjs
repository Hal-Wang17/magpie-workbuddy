import assert from 'node:assert/strict'
import test from 'node:test'
import { Agent2APIGatewayPlugin } from '../src/index.mjs'
import WorkBuddyPlugin from '../src/index.mjs'

const profile = JSON.stringify({ type: 'magpie-workbuddy-agent2api/v1', slots: [1, 2] })

test('the installed package exposes only WorkBuddy account sign-in by default', async () => {
  const plugin = await WorkBuddyPlugin()
  assert.equal(plugin.auth.provider, 'workbuddy')
  assert.deepEqual(plugin.auth.methods.map(method => method.labels.zh),
    ['网页登录', '导入本机登录态', '导入凭据文件'])
})

test('the Agent2API entry is registered only when the package enables it at load', async () => {
  const disabled = await Agent2APIGatewayPlugin()
  const disabledConfig = {}
  disabled.config(disabledConfig)
  assert.equal(disabled.auth.provider, undefined)
  assert.equal(disabledConfig.provider, undefined)
  assert.equal((await WorkBuddyPlugin(undefined, { agent2api: true })).auth.provider, 'workbuddy')
  const plugin = await Agent2APIGatewayPlugin(undefined, { agent2api: true })
  const config = {}
  plugin.config(config)
  assert.equal(plugin.auth.provider, 'workbuddy-agent2api')
  assert.ok(config.provider['workbuddy-agent2api'])
  assert.equal(plugin.auth.methods.length, 1)
  assert.equal(plugin.auth.methods[0].labels.zh, 'Agent2API 网关专用 API Key')
  assert.equal((await WorkBuddyPlugin()).auth.options, undefined)

  assert.equal(typeof Agent2APIGatewayPlugin, 'function')
})

test('import matches the saved gateway slot after its key changes', async t => {
  const { auth } = await Agent2APIGatewayPlugin(undefined, { agent2api: true })
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ id: 'demo' }] }))
  const variables = ['MAGPIE_WB_AGENT2API_KEY_1', 'MAGPIE_WB_AGENT2API_KEY_2']
  for (const name of variables) {
    const previous = process.env[name]
    t.after(() => {
      if (previous === undefined) delete process.env[name]
      else process.env[name] = previous
    })
  }
  process.env.MAGPIE_WB_AGENT2API_KEY_1 = 'mock-first'
  process.env.MAGPIE_WB_AGENT2API_KEY_2 = 'mock-second'
  const original = await auth.import([profile])
  process.env.MAGPIE_WB_AGENT2API_KEY_1 = 'mock-replacement'
  const updated = await auth.import([profile])

  // Magpie's API key store drops top-level accountId after import.
  function stored({ type, key, metadata }) {
    assert.equal(type, 'success')
    return { type: 'api', key, metadata }
  }
  const current = stored(updated[0])
  assert.notEqual(current.key, original[0].key)
  assert.equal(auth.same(current, stored(original[0])), true)
  assert.equal(auth.same(current, stored(original[1])), false)
  assert.equal(auth.same(current, { type: 'api', key: current.key }), undefined)
})

test('cancelling while reading the model list preserves the cancellation reason', async t => {
  const { provider } = await Agent2APIGatewayPlugin(undefined, { agent2api: true })
  const control = new AbortController()
  t.mock.method(globalThis, 'fetch', async (_url, { signal }) => new Response(new ReadableStream({
    pull(controller) {
      control.abort()
      controller.error(signal.reason)
    }
  })))
  const auth = { type: 'api', key: 'mock-gateway' }
  await assert.rejects(provider.models({}, { auth, signal: control.signal }), { name: 'AbortError' })
})
