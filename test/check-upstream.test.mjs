import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  checkForUpdate,
  planRecordUpdate,
  selectLatestStableRelease,
  validateUpstreamRecord,
} from '../scripts/check-upstream.mjs'
import {
  UPSTREAM_REPO,
  UPSTREAM_REPO_URL,
  compareVersions,
  parseStableWorkBuddyTag,
} from '../src/upstream-update.mjs'

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function recordFor(version, tag = `wasm-workbuddy-v${version}`) {
  return {
    schemaVersion: 1,
    upstreamRepository: UPSTREAM_REPO,
    component: 'wasm/workbuddy',
    latestStableVersion: version,
    latestStableTag: tag,
    releaseUrl: `${UPSTREAM_REPO_URL}/releases/tag/${tag}`,
  }
}

async function makeFixture(t, { record = recordFor('0.1.9'), integrated = '0.1.8' } = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'magpie-workbuddy-upstream-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const recordFile = path.join(directory, 'upstream-release.json')
  const corePackFile = path.join(directory, 'pack.json')
  await fs.writeFile(recordFile, `${JSON.stringify(record, null, 2)}\n`, 'utf8')
  await fs.writeFile(corePackFile, `${JSON.stringify({ version: integrated })}\n`, 'utf8')
  return { recordFile, corePackFile }
}

function response(payload, status = 200) {
  return {
    status,
    ok: status >= 200 && status < 300,
    async json() {
      return payload
    },
  }
}

test('stable WorkBuddy parser accepts only the domestic X.Y.Z release tag format', () => {
  assert.deepEqual(parseStableWorkBuddyTag('wasm-workbuddy-v0.1.10'), {
    tag: 'wasm-workbuddy-v0.1.10',
    version: '0.1.10',
  })
  for (const tag of [
    'wasm-workbuddy-intl-v0.1.10',
    'wasm-workbuddy-v0.2.0-beta.1',
    'wasm-workbuddy-v0.1.10-rc.1',
    'wasm-workbuddy-v0.1.10.1',
    'wasm-workbuddy-v0.1',
    'v0.1.10',
    'wasm-workbuddy-v0.1.10^{}',
  ]) {
    assert.equal(parseStableWorkBuddyTag(tag), null, tag)
  }
})

test('latest release selection uses numeric version order and ignores other channels', () => {
  const latest = selectLatestStableRelease([
    'wasm-workbuddy-intl-v9.9.9',
    'wasm-workbuddy-v0.1.9',
    'wasm-workbuddy-v0.1.10',
    'wasm-workbuddy-v2.0.0-beta.1',
    'release-notes',
  ])
  assert.equal(latest.version, '0.1.10')
  assert.equal(latest.tag, 'wasm-workbuddy-v0.1.10')
  assert.throws(() => selectLatestStableRelease(['wasm-workbuddy-v2.0.0-beta.1']), /没有可用的/)
})

test('check writes the newest stable release after reading every tags page', async (t) => {
  const { recordFile, corePackFile } = await makeFixture(t)
  const secondPage = [
    { name: 'wasm-workbuddy-v0.1.11' },
    { name: 'wasm-workbuddy-v0.2.0-beta.1' },
    { name: 'wasm-workbuddy-intl-v9.9.9' },
  ]
  const firstPage = [
    { name: 'wasm-workbuddy-v0.1.10' },
    ...Array.from({ length: 99 }, (_, index) => ({ name: `unrelated-tag-${index}` })),
  ]
  const requestedPages = []
  const fetchImpl = async (url, options) => {
    requestedPages.push(Number(new URL(url).searchParams.get('page')))
    assert.equal(new URL(url).hostname, 'api.github.com')
    assert.equal(new URL(url).pathname, `/repos/${UPSTREAM_REPO}/tags`)
    assert.equal(options.headers.Authorization, 'Bearer test-token')
    return response(requestedPages.at(-1) === 1 ? firstPage : secondPage)
  }

  const result = await checkForUpdate({
    recordFile,
    corePackFile,
    fetchImpl,
    token: 'test-token',
  })

  assert.deepEqual(requestedPages, [1, 2])
  assert.equal(result.changed, true)
  assert.equal(result.previousVersion, '0.1.9')
  assert.equal(result.recordedVersion, '0.1.11')
  assert.equal(result.upstreamLatestVersion, '0.1.11')
  assert.equal(result.integratedVersion, '0.1.8')
  assert.equal(result.pendingMigration, true)
  assert.deepEqual(JSON.parse(await fs.readFile(recordFile, 'utf8')), recordFor('0.1.11'))
})

test('same, older, and prerelease tags never rewrite or downgrade the record', async (t) => {
  const { recordFile, corePackFile } = await makeFixture(t)
  const before = await fs.readFile(recordFile, 'utf8')
  const fetchImpl = async () => response([
    { name: 'wasm-workbuddy-v0.1.8' },
    { name: 'wasm-workbuddy-v0.1.9' },
    { name: 'wasm-workbuddy-v0.2.0-beta.1' },
  ])

  const result = await checkForUpdate({ recordFile, corePackFile, fetchImpl, token: '' })

  assert.equal(result.changed, false)
  assert.equal(result.recordedVersion, '0.1.9')
  assert.equal(result.upstreamLatestVersion, '0.1.9')
  assert.equal(result.pendingMigration, true)
  assert.equal(await fs.readFile(recordFile, 'utf8'), before)
})

test('API, network, JSON, and empty-channel failures leave the record untouched', async (t) => {
  const { recordFile, corePackFile } = await makeFixture(t)
  const before = await fs.readFile(recordFile, 'utf8')
  const failures = [
    {
      name: 'network',
      fetchImpl: async () => { throw new Error('offline') },
      expected: /无法连接 GitHub API/,
    },
    {
      name: 'HTTP 403',
      fetchImpl: async () => response({ message: 'rate limited' }, 403),
      expected: /HTTP 403/,
    },
    {
      name: 'invalid JSON',
      fetchImpl: async () => ({
        status: 200,
        ok: true,
        async json() {
          throw new SyntaxError('bad JSON')
        },
      }),
      expected: /无法解析的 JSON/,
    },
    {
      name: 'no stable domestic tag',
      fetchImpl: async () => response([
        { name: 'wasm-workbuddy-intl-v0.1.9' },
        { name: 'wasm-workbuddy-v0.2.0-beta.1' },
      ]),
      expected: /没有可用的/,
    },
  ]

  for (const failure of failures) {
    await assert.rejects(
      checkForUpdate({ recordFile, corePackFile, fetchImpl: failure.fetchImpl, token: '' }),
      failure.expected,
      failure.name,
    )
    assert.equal(await fs.readFile(recordFile, 'utf8'), before, failure.name)
  }
})

test('a malformed record fails before any network request or overwrite', async (t) => {
  const invalidRecord = recordFor('0.1.9')
  invalidRecord.latestStableVersion = '0.1.8'
  const { recordFile, corePackFile } = await makeFixture(t, { record: invalidRecord })
  const before = await fs.readFile(recordFile, 'utf8')
  let fetchCalls = 0
  const fetchImpl = async () => {
    fetchCalls++
    return response([{ name: 'wasm-workbuddy-v0.1.10' }])
  }

  await assert.rejects(
    checkForUpdate({ recordFile, corePackFile, fetchImpl, token: '' }),
    /latestStableVersion 必须与 latestStableTag/,
  )
  assert.equal(fetchCalls, 0)
  assert.equal(await fs.readFile(recordFile, 'utf8'), before)
})

test('repository release record is valid and covers the integrated kernel', async () => {
  const record = JSON.parse(
    await fs.readFile(path.join(repositoryRoot, 'upstream-release.json'), 'utf8'),
  )
  const pack = JSON.parse(await fs.readFile(path.join(repositoryRoot, 'core', 'pack.json'), 'utf8'))

  assert.equal(validateUpstreamRecord(record), record)
  assert.match(pack.version, /^\d+\.\d+\.\d+$/)
  assert.ok(
    compareVersions(record.latestStableVersion, pack.version) >= 0,
    `upstream-release.json (${record.latestStableVersion}) 不能落后于 core/pack.json (${pack.version})`,
  )
  assert.equal(planRecordUpdate(record, [record.latestStableTag]).changed, false)
})
