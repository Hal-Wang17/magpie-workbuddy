import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  UPSTREAM_REPO,
  UPSTREAM_REPO_URL,
  compareVersions,
  parseStableWorkBuddyTag,
} from '../src/upstream-update.mjs'

const RECORD_SCHEMA_VERSION = 1
const COMPONENT = 'wasm/workbuddy'
const GITHUB_API = 'https://api.github.com'
const TAGS_PER_PAGE = 100
const MAX_PAGES = 100
const REQUEST_TIMEOUT_MS = 15_000

const here = path.dirname(fileURLToPath(import.meta.url))
const repositoryRoot = path.resolve(here, '..')
const defaultRecordFile = path.join(repositoryRoot, 'upstream-release.json')
const defaultCorePackFile = path.join(repositoryRoot, 'core', 'pack.json')

function recordError(message) {
  return new Error(`上游版本记录无效：${message}`)
}

export function validateUpstreamRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw recordError('需要 JSON 对象')
  }
  if (value.schemaVersion !== RECORD_SCHEMA_VERSION) {
    throw recordError(`schemaVersion 必须是 ${RECORD_SCHEMA_VERSION}`)
  }
  if (value.upstreamRepository !== UPSTREAM_REPO) {
    throw recordError(`upstreamRepository 必须是 ${UPSTREAM_REPO}`)
  }
  if (value.component !== COMPONENT) {
    throw recordError(`component 必须是 ${COMPONENT}`)
  }
  const stable = parseStableWorkBuddyTag(value.latestStableTag)
  if (!stable) {
    throw recordError('latestStableTag 不是 WorkBuddy 国内版正式标签')
  }
  if (value.latestStableVersion !== stable.version) {
    throw recordError('latestStableVersion 必须与 latestStableTag 的版本号一致')
  }
  const expectedReleaseUrl = `${UPSTREAM_REPO_URL}/releases/tag/${stable.tag}`
  if (value.releaseUrl !== expectedReleaseUrl) {
    throw recordError(`releaseUrl 必须是 ${expectedReleaseUrl}`)
  }
  return value
}

function tagNamesFromResponse(payload) {
  if (!Array.isArray(payload)) {
    throw new Error('GitHub API 标签响应不是数组')
  }
  return payload.map((entry, index) => {
    if (!entry || typeof entry.name !== 'string' || !entry.name.trim()) {
      throw new Error(`GitHub API 标签响应第 ${index + 1} 项缺少名称`)
    }
    return entry.name.trim()
  })
}

export async function fetchUpstreamTags(options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch
  if (typeof fetchImpl !== 'function') {
    throw new Error('当前 Node.js 不提供 fetch')
  }
  const token = options.token ?? process.env.GITHUB_TOKEN
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'magpie-workbuddy-upstream-check',
    'X-GitHub-Api-Version': '2022-11-28',
  }
  if (token) headers.Authorization = `Bearer ${token}`

  const names = []
  for (let page = 1; page <= MAX_PAGES; page++) {
    const url = `${GITHUB_API}/repos/${UPSTREAM_REPO}/tags?per_page=${TAGS_PER_PAGE}&page=${page}`
    let response
    try {
      response = await fetchImpl(url, {
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      throw new Error(`无法连接 GitHub API：${error?.message || error}`)
    }
    if (!response || typeof response.status !== 'number') {
      throw new Error('GitHub API 返回了无效响应')
    }
    if (!response.ok) {
      throw new Error(`GitHub API 请求失败（HTTP ${response.status}）`)
    }
    let payload
    try {
      payload = await response.json()
    } catch {
      throw new Error('GitHub API 返回了无法解析的 JSON')
    }
    const pageNames = tagNamesFromResponse(payload)
    names.push(...pageNames)
    if (pageNames.length < TAGS_PER_PAGE) return names
  }
  throw new Error(`GitHub API 标签超过 ${MAX_PAGES} 页，已停止检查`)
}

export function selectLatestStableRelease(tags) {
  const stable = []
  for (const tag of tags) {
    const parsed = parseStableWorkBuddyTag(tag)
    if (parsed) stable.push(parsed)
  }
  if (stable.length === 0) {
    throw new Error('上游没有可用的 WorkBuddy 国内版正式标签')
  }
  stable.sort((left, right) => {
    const byVersion = compareVersions(right.version, left.version)
    if (byVersion !== 0) return byVersion
    return left.tag < right.tag ? -1 : left.tag > right.tag ? 1 : 0
  })
  return stable[0]
}

function buildRecord(latest) {
  return {
    schemaVersion: RECORD_SCHEMA_VERSION,
    upstreamRepository: UPSTREAM_REPO,
    component: COMPONENT,
    latestStableVersion: latest.version,
    latestStableTag: latest.tag,
    releaseUrl: `${UPSTREAM_REPO_URL}/releases/tag/${latest.tag}`,
  }
}

export function planRecordUpdate(record, tags) {
  validateUpstreamRecord(record)
  const upstreamLatest = selectLatestStableRelease(tags)
  const previousVersion = record.latestStableVersion
  if (compareVersions(upstreamLatest.version, previousVersion) <= 0) {
    return {
      changed: false,
      previousVersion,
      upstreamLatest,
      record,
    }
  }
  return {
    changed: true,
    previousVersion,
    upstreamLatest,
    record: buildRecord(upstreamLatest),
  }
}

function coreKernelVersion(pack) {
  const version = String(pack?.version ?? '').trim()
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error('core/pack.json 的 version 不是 X.Y.Z 格式')
  }
  return version
}

async function readJson(file, label) {
  let text
  try {
    text = await fs.readFile(file, 'utf8')
  } catch (error) {
    throw new Error(`无法读取${label} ${file}：${error?.message || error}`)
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`${label} ${file} 不是有效的 JSON`)
  }
}

export async function checkForUpdate(options = {}) {
  const recordFile = options.recordFile || defaultRecordFile
  const corePackFile = options.corePackFile || defaultCorePackFile
  const record = validateUpstreamRecord(await readJson(recordFile, '上游版本记录'))
  const integratedVersion = coreKernelVersion(await readJson(corePackFile, '内核清单'))
  const tags = await fetchUpstreamTags(options)
  const plan = planRecordUpdate(record, tags)

  if (plan.changed) {
    await fs.writeFile(recordFile, `${JSON.stringify(plan.record, null, 2)}\n`, 'utf8')
  }
  return {
    changed: plan.changed,
    previousVersion: plan.previousVersion,
    recordedVersion: plan.record.latestStableVersion,
    upstreamLatestVersion: plan.upstreamLatest.version,
    integratedVersion,
    pendingMigration: compareVersions(plan.record.latestStableVersion, integratedVersion) > 0,
    record: plan.record,
  }
}

async function main() {
  const result = await checkForUpdate()
  if (result.changed) {
    console.log(
      `已记录 WorkBuddy 上游正式版 v${result.recordedVersion}（此前为 v${result.previousVersion}）。`,
    )
  } else {
    console.log(
      `版本记录无需改动：已记录 v${result.recordedVersion}，上游最高正式版为 v${result.upstreamLatestVersion}。`,
    )
  }
  console.log(
    result.pendingMigration
      ? `当前集成内核为 v${result.integratedVersion}，仍需人工移植。`
      : `当前集成内核为 v${result.integratedVersion}，已涵盖记录的版本。`,
  )
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : ''
if (invokedPath === import.meta.url) {
  main().catch((error) => {
    console.error(`[workbuddy-upstream] ${error?.message || error}`)
    process.exitCode = 1
  })
}
