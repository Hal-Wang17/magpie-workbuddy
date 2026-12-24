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

  assert.match(svg.toString('utf8'), /^<svg width="40" height="40" viewBox="0 0 40 40"/)
  assert.equal(manifest.magpie.icon, icon)
  assert.equal(browser.auth.icon, icon)
  assert.equal(gateway.auth.icon, icon)
})
