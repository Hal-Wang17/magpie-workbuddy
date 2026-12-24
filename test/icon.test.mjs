import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import { WorkBuddyPlugin, Agent2APIGatewayPlugin } from '../src/index.mjs'

test('both provider entries use the bundled official WorkBuddy SVG icon', async () => {
  const svg = await readFile(new URL('../assets/logo.svg', import.meta.url))
  const icon = 'data:image/svg+xml;base64,' + svg.toString('base64')
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  const browser = await WorkBuddyPlugin()
  const gateway = await Agent2APIGatewayPlugin()

  const text = svg.toString('utf8')
  assert.match(text, /^<svg width="280" height="280" viewBox="0 0 280 280"/)
  assert.match(text, /rx="60\.4211"/)
  assert.match(text, /#0EC8A9/i)
  assert.match(text, /#01C886/i)
  assert.equal(manifest.magpie.icon, icon)
  assert.equal(browser.auth.icon, icon)
  assert.equal(gateway.auth.icon, icon)
})
