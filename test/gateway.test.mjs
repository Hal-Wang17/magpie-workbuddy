import assert from 'node:assert/strict'
import test from 'node:test'
import { Agent2APIGatewayPlugin } from '../src/index.mjs'

const profile = JSON.stringify({ type: 'magpie-workbuddy-agent2api/v1', slots: [1, 2] })

test('import matches the saved gateway slot after its key changes', async t => {
  const { auth } = await Agent2APIGatewayPlugin()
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
  const { provider } = await Agent2APIGatewayPlugin()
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
