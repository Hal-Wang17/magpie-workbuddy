import assert from 'node:assert/strict'
import test from 'node:test'
import { WorkBuddyPlugin } from '../src/index.mjs'

test('identical first messages in distinct Magpie sessions use different conversations', async t => {
  const conversations = []
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const headers = new Headers(init.headers)
    assert.equal(headers.has('x-magpie-session'), false)
    conversations.push(headers.get('x-conversation-id'))
    const frame = { choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] }
    return new Response('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n', {
      headers: { 'content-type': 'text/event-stream' }
    })
  })
  const hooks = await WorkBuddyPlugin()
  const { baseURL, fetch } = await hooks.auth.loader(async () => ({
    type: 'oauth', access: 'offline-only',
    workbuddyCN: { identity: 'demo', details: { uid: 'demo', expiresAt: Date.now() + 7200000 } }
  }))
  const model = { id: 'auto', providerID: 'workbuddy' }
  for (const sessionID of ['first', 'second', 'first']) {
    const headers = {}
    await hooks['chat.headers']({ model, sessionID }, { headers })
    const response = await fetch(baseURL + '/chat/completions', {
      method: 'POST', headers,
      body: JSON.stringify({ model: model.id, messages: [{ role: 'user', content: '你好' }] })
    })
    assert.equal(response.status, 200, await response.text())
  }
  assert.equal(conversations.length, 3)
  assert.ok(conversations.every(Boolean))
  assert.notEqual(conversations[0], conversations[1])
  assert.equal(conversations[0], conversations[2])
  const other = { headers: {} }
  await hooks['chat.headers']({ model: { providerID: 'other' }, sessionID: 'first' }, other)
  assert.deepEqual(other.headers, {})
})
