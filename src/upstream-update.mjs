import { execFile as nodeExecFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const UPSTREAM_REPO = 'ProvidersPlugin/Agent2Providers'
const UPSTREAM_REPO_URL = `https://github.com/${UPSTREAM_REPO}`
const TAG_PREFIX = 'wasm-workbuddy-v'
const RELEASE_TAG_RE = /^wasm-workbuddy-v(\d+)\.(\d+)\.(\d+)$/
const LS_REMOTE_TAG_RE = /^refs\/tags\/wasm-workbuddy-v(\d+)\.(\d+)\.(\d+)$/
const ACTION_ID = 'upstream-update'
const SUMMARY_LIMIT = 296
const DEFAULT_TTL_MS = 6 * 60 * 60 * 1000

const here = path.dirname(fileURLToPath(import.meta.url))
const defaultCoreDir = path.resolve(here, '..', 'core')
const defaultCacheDir = path.join(os.homedir(), '.cache', 'magpie-workbuddy')
const defaultCacheFile = path.join(defaultCacheDir, 'upstream.json')

export function compareVersions(a, b) {
  const parse = (v) => {
    const m = String(v ?? '').trim().replace(/^v/, '').match(/^(\d+)\.(\d+)\.(\d+)$/)
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0]
  }
  const left = parse(a)
  const right = parse(b)
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1
  }
  return 0
}

function cleanEnv(env = process.env) {
  const out = {}
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined && v !== null) out[k] = String(v)
  }
  out.GIT_TERMINAL_PROMPT = '0'
  out.GCM_INTERACTIVE = 'Never'
  return out
}

function isHttpUrl(value) {
  if (typeof value !== 'string' || !/^https?:\/\/[^\s]+$/.test(value.trim())) return false
  try {
    const u = new URL(value.trim())
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

let cachedGitProxy
async function readGitProxy(execFileImpl, env) {
  if (cachedGitProxy !== undefined) return cachedGitProxy
  try {
    const out = await runChild(execFileImpl, 'git', ['config', '--get', 'http.proxy'], 2500, env)
    const value = String(out || '').trim()
    cachedGitProxy = isHttpUrl(value) ? value : null
  } catch {
    cachedGitProxy = null
  }
  return cachedGitProxy
}

async function proxyCandidates(options = {}) {
  if (options.proxy === '') return []
  const execFileImpl = options.execFileImpl
  const env = options.env || process.env
  const list = []
  if (typeof options.proxy === 'string' && options.proxy.trim()) {
    if (isHttpUrl(options.proxy)) list.push(options.proxy.trim())
  }
  for (const key of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']) {
    const value = typeof env[key] === 'string' ? env[key].trim() : ''
    if (isHttpUrl(value)) list.push(value)
  }
  list.push('http://127.0.0.1:7897')
  if (execFileImpl) {
    try {
      const out = await runChild(execFileImpl, 'git', ['config', '--get', 'http.proxy'], 2500, env)
      const value = String(out || '').trim()
      if (isHttpUrl(value)) list.push(value)
    } catch {}
  } else {
    const gitProxy = await readGitProxy(undefined, env)
    if (gitProxy) list.push(gitProxy)
  }
  list.push('http://127.0.0.1:17895')
  return [...new Set(list)]
}

function runChild(execFileImpl, cmd, args, timeout, env) {
  const fn = execFileImpl || nodeExecFile
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (err, stdout, stderr) => {
      if (settled) return
      settled = true
      if (err) {
        const detail = String(stderr || err.message || err).trim().slice(0, 160)
        reject(new Error(detail || `${cmd} failed`))
        return
      }
      resolve(String(stdout ?? ''))
    }
    try {
      const ret = fn(cmd, args, {
        timeout,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
        env: cleanEnv(env),
      }, finish)
      if (ret && typeof ret.then === 'function') {
        ret.then((r) => finish(null, r?.stdout ?? r, r?.stderr ?? ''), (e) => finish(e))
      }
    } catch (err) {
      finish(err)
    }
  })
}

async function fetchTextViaFetch(url, proxy, options) {
  const fetchImpl = options.fetchImpl || globalThis.fetch
  if (typeof fetchImpl !== 'function') throw new Error('fetch unavailable')
  const signal = options.signal
    ? AbortSignal.any([options.signal, AbortSignal.timeout(7000)])
    : AbortSignal.timeout(7000)
  const init = { signal, redirect: 'follow' }
  if (proxy) init.proxy = proxy
  const res = await fetchImpl(url, init)
  if (!res || !res.ok) throw new Error(`HTTP ${res?.status ?? 'error'}`)
  return res.text()
}

async function fetchTextViaCurl(url, proxy, options) {
  const args = ['-sSL', '--fail', '--max-time', '6', '--connect-timeout', '4', '--ssl-no-revoke']
  if (proxy) args.push('-x', proxy)
  else args.push('--noproxy', '*')
  args.push(url)
  return runChild(options.execFileImpl, 'curl.exe', args, 7000, options.env)
}

async function fetchText(url, proxies, options = {}) {
  const candidates = [...proxies, null]
  let lastError
  if (!options.curlOnly) {
    for (const proxy of candidates) {
      try {
        return await fetchTextViaFetch(url, proxy, options)
      } catch (err) {
        lastError = err
      }
    }
  }
  for (const proxy of candidates) {
    try {
      return await fetchTextViaCurl(url, proxy, options)
    } catch (err) {
      lastError = err
    }
  }
  throw lastError || new Error(`无法下载 ${url}`)
}

function decodeEntities(text) {
  return String(text ?? '')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/gi, '&')
}

function isNoiseLine(line) {
  const plain = String(line).replace(/^•\s*/, '').replace(/^#+\s*/, '').trim()
  if (!plain) return true
  if (/^(核心更新|其他更新|更新内容|更新说明|主要更新|新特性|版本更新)[:：]?$/i.test(plain)) return true
  if (/^版本\s*[:：]\s*v?\d+\.\d+\.\d+\s*(→|->|到|至)\s*v?\d+\.\d+\.\d+/i.test(plain)) return true
  if (/^[\d.]+\s*(→|->)\s*[\d.]+$/.test(plain)) return true
  return false
}

function htmlToLines(html) {
  const decoded = decodeEntities(html)
    .replace(/<li[^>]*>/gi, '\n')
    .replace(/<\/li\s*>/gi, '\n')
    .replace(/<\/?(?:ol|ul)[^>]*>/gi, '\n')
    .replace(/<h[1-6][^>]*>/gi, '\n')
    .replace(/<\/h[1-6]\s*>/gi, '\n')
    .replace(/<p[^>]*>/gi, '\n')
    .replace(/<\/p\s*>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
  return decoded
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line && !isNoiseLine(line))
}

export function parseUpstreamTags(stdout) {
  const versions = new Set()
  for (const raw of String(stdout ?? '').split(/\r?\n/)) {
    const parts = raw.trim().split(/\s+/)
    const ref = parts[1] || ''
    const m = LS_REMOTE_TAG_RE.exec(ref)
    if (m) versions.add(`${Number(m[1])}.${Number(m[2])}.${Number(m[3])}`)
  }
  return [...versions].sort((a, b) => compareVersions(b, a))
}

export function parseAtomReleases(xml) {
  const releases = []
  const entries = String(xml ?? '').match(/<entry\b[\s\S]*?<\/entry>/g) || []
  for (const entry of entries) {
    const linkMatch = entry.match(/<link[^>]*href="([^"]+)"/)
    const idMatch = entry.match(/<id>([^<]+)<\/id>/)
    const href = linkMatch ? decodeEntities(linkMatch[1]) : ''
    const idText = idMatch ? decodeEntities(idMatch[1]) : ''
    const tagMatch = href.match(/\/releases\/tag\/(wasm-workbuddy-v\d+\.\d+\.\d+)(?:$|[?#])/) ||
      idText.match(/(?:^|\/)?(wasm-workbuddy-v\d+\.\d+\.\d+)$/)
    if (!tagMatch || !RELEASE_TAG_RE.test(tagMatch[1])) continue
    const tag = tagMatch[1]
    const version = tag.slice(TAG_PREFIX.length)
    const contentMatch = entry.match(/<content[^>]*>([\s\S]*?)<\/content>/)
    const notes = contentMatch ? htmlToLines(contentMatch[1]) : []
    const url = href.startsWith('https://') ? href : `${UPSTREAM_REPO_URL}/releases/tag/${tag}`
    releases.push({ version, tag, url, notes })
  }
  releases.sort((a, b) => compareVersions(b.version, a.version))
  return releases
}

export function parseDiffFiles(diff) {
  const files = new Set()
  const text = String(diff ?? '')
  for (const m of text.matchAll(/^diff --git a\/(\S+) b\/(\S+)$/gm)) files.add(m[2])
  for (const m of text.matchAll(/^\+\+\+ b\/(\S+)$/gm)) {
    if (m[1] !== '/dev/null') files.add(m[1])
  }

  const core = []
  const shared = []
  let ignoredCount = 0
  let otherCount = 0
  for (const file of [...files].sort()) {
    if (file.startsWith('wasm/workbuddy/')) core.push(file)
    else if (file.startsWith('wasm/workbuddy-intl/')) ignoredCount++
    else if (
      file.startsWith('wasm/sdk/') ||
      file.startsWith('wasm/common/') ||
      file.startsWith('crates/') ||
      file === 'wasm/Cargo.lock' ||
      file === 'wasm/Cargo.toml'
    ) shared.push(file)
    else otherCount++
  }
  return { files: [...files].sort(), core, shared, ignoredCount, otherCount }
}

const normItem = (v) => (typeof v === 'string' ? v : JSON.stringify(v))
function arrDiff(a, b) {
  const left = Array.isArray(a) ? a : []
  const right = Array.isArray(b) ? b : []
  const lSet = new Set(left.map(normItem))
  const rSet = new Set(right.map(normItem))
  return {
    added: right.filter((x) => !lSet.has(normItem(x))).map(normItem),
    removed: left.filter((x) => !rSet.has(normItem(x))).map(normItem),
  }
}

export function diffWasmJson(localJson, upstreamJson) {
  let local
  let upstream
  try {
    local = typeof localJson === 'string' ? JSON.parse(localJson) : localJson
    upstream = typeof upstreamJson === 'string' ? JSON.parse(upstreamJson) : upstreamJson
  } catch (err) {
    return { changed: null, error: err.message, summary: 'wasm.json 解析失败' }
  }
  if (!local || !upstream || typeof local !== 'object' || typeof upstream !== 'object') {
    return { changed: null, error: 'invalid wasm.json', summary: 'wasm.json 内容无效' }
  }
  const parts = []
  for (const key of ['abi', 'verified', 'memory_mib', 'concurrency']) {
    if (local[key] !== upstream[key]) parts.push(`${key}: ${local[key]} → ${upstream[key]}`)
  }
  for (const key of ['requires', 'origins', 'helpers']) {
    const { added, removed } = arrDiff(local[key], upstream[key])
    if (added.length) parts.push(`${key} 新增 ${added.join('、')}`)
    if (removed.length) parts.push(`${key} 移除 ${removed.join('、')}`)
  }
  const changed = parts.length > 0
  return {
    changed,
    summary: changed ? `wasm.json 有变化：${parts.join('；')}` : 'wasm.json 无变化',
    parts,
  }
}

function compareUrl(fromVersion, toVersion) {
  if (!fromVersion || !toVersion) return `${UPSTREAM_REPO_URL}/releases`
  return `${UPSTREAM_REPO_URL}/compare/wasm-workbuddy-v${fromVersion}...wasm-workbuddy-v${toVersion}`
}

export async function getBaseline(options = {}) {
  const coreDir = options.coreDir || defaultCoreDir
  const pack = JSON.parse(await fs.readFile(path.join(coreDir, 'pack.json'), 'utf8'))
  let wasmJsonText = ''
  try {
    wasmJsonText = await fs.readFile(path.join(coreDir, 'wasm.json'), 'utf8')
  } catch {}
  return { version: String(pack.version || ''), wasmJsonText, pack }
}

async function listRemoteVersions(options, proxies) {
  const candidates = [...proxies, null]
  let lastError
  for (const proxy of candidates) {
    const args = [
      '-c', 'credential.helper=',
      '-c', 'core.askPass=',
      '-c', `http.proxy=${proxy || ''}`,
      'ls-remote', '--tags',
      `${UPSTREAM_REPO_URL}.git`,
      `refs/tags/${TAG_PREFIX}*`,
    ]
    try {
      const stdout = await runChild(options.execFileImpl, 'git', args, 10000, options.env)
      const versions = parseUpstreamTags(stdout)
      if (versions.length) return versions
      lastError = new Error('未找到 wasm-workbuddy 正式版本标签')
    } catch (err) {
      lastError = err
    }
  }
  throw lastError || new Error('git ls-remote 失败')
}

function selectReleaseNotes(atomReleases, current, latest) {
  const inRange = atomReleases
    .filter((r) => compareVersions(r.version, current) > 0 && compareVersions(r.version, latest) <= 0)
    .sort((a, b) => compareVersions(b.version, a.version))
  const items = []
  const seen = new Set()
  for (const r of inRange) {
    const forVersion = []
    for (const rawLine of r.notes) {
      const line = rawLine.replace(/^•\s*/, '').trim()
      if (isNoiseLine(line) || seen.has(line)) continue
      seen.add(line)
      forVersion.push(line)
      items.push({ version: r.version, text: line })
    }
    if (!forVersion.length) items.push({ version: r.version, text: '详见 GitHub 发布说明' })
  }
  return { inRange, items }
}

function compact(text, max) {
  const clean = String(text).replace(/\s+/g, ' ').trim()
  return clean.length <= max ? clean : clean.slice(0, Math.max(1, max - 1)) + '…'
}

export function buildSummary(state, { withUrlNote = false } = {}) {
  const diff = state.diffFiles || { core: [], shared: [], otherCount: 0, ignoredCount: 0 }
  const coreNames = (diff.core || []).map((f) => f.replace('wasm/workbuddy/', '').replace(/^.*\//, ''))
  const wasmChange = state.wasmJsonChanges
  const wasmText = wasmChange && wasmChange.changed === true
    ? compact(wasmChange.summary, 52)
    : wasmChange && wasmChange.changed === false
      ? 'wasm.json 无变化'
      : 'wasm.json 未核实(点对比页核对)'

  const fixedParts = [
    `改动:内核${diff.core.length}${coreNames.length ? '(' + compact(coreNames.join(','), 32) + ')' : ''} 公共${diff.shared.length} 其他${diff.otherCount} 国际版${diff.ignoredCount}`,
    wasmText.replace('wasm.json ', 'wasm.json'),
    '移植:①换core/workbuddy.wasm ②同步core/pack.json版本和签名 ③改src/abi.mjs哈希与版本文案 ④核对core/wasm.json',
  ]

  const needsRenewalCheck = (diff.core || []).some((f) => /session|refresh|token|auth|credential/i.test(f)) ||
    (state.notes || []).some((n) => /续期|刷新凭据|刷新令牌|防重放/.test(n.text))
  if (needsRenewalCheck) fixedParts.push('⑤核对src/account.mjs、src/host.mjs续期适配')

  const prefix = `上游 ${state.current} → ${state.latest}${state.stale ? '(缓存)' : ''}`
  const tail = withUrlNote ? '(已打开GitHub对比页)' : ''
  const fixedText = fixedParts.join('；')
  const budget = SUMMARY_LIMIT - prefix.length - fixedText.length - tail.length - 4

  let notesText = ''
  if (budget > 20 && Array.isArray(state.notes)) {
    const picked = []
    let used = 0
    for (const n of state.notes) {
      if (picked.length >= 3) break
      const piece = compact(n.text, 40)
      const addLen = piece.length + (picked.length ? 2 : 4)
      if (used + addLen > budget) continue
      picked.push(piece)
      used += addLen
    }
    if (picked.length) notesText = ' 要点: ' + picked.join(' / ')
  }

  let result = `${prefix}${notesText} | ${fixedText}${tail}`
  if (result.length > SUMMARY_LIMIT) result = `${prefix} | ${fixedText}${tail}`
  return result.slice(0, SUMMARY_LIMIT)
}

async function readJsonFile(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'))
  } catch {
    return null
  }
}

async function writeJsonFile(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, JSON.stringify(data, null, 2), 'utf8')
}

const inflight = new Map()

export async function performCheck(options = {}) {
  const now = options.now || (() => Date.now())
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS
  const cacheFile = options.cacheFile || defaultCacheFile
  const cached = await readJsonFile(cacheFile)
  const baseline = await getBaseline(options)
  const current = baseline.version

  if (!options.force && cached && cached.latest && now() - (cached.checkedAt || 0) < ttlMs) {
    return {
      ...cached,
      current,
      ok: true,
      stale: false,
      updateAvailable: compareVersions(cached.latest, current) > 0,
      cached: true,
    }
  }

  try {
    const proxies = await proxyCandidates(options)
    let latest
    let atomXml = ''
    let gotViaGit = false
    try {
      const versions = await listRemoteVersions(options, proxies)
      latest = versions[0]
      gotViaGit = true
    } catch (gitErr) {
      try {
        atomXml = await fetchText(`${UPSTREAM_REPO_URL}/releases.atom`, proxies, options)
        const releases = parseAtomReleases(atomXml)
        if (!releases.length) throw new Error('Atom 中无正式版')
        latest = releases[0].version
      } catch {
        throw gitErr
      }
    }

    const updateAvailable = compareVersions(latest, current) > 0
    if (!atomXml) {
      try {
        atomXml = await fetchText(`${UPSTREAM_REPO_URL}/releases.atom`, proxies, options)
      } catch {}
    }
    const atomReleases = parseAtomReleases(atomXml)
    const { inRange, items } = updateAvailable
      ? selectReleaseNotes(atomReleases, current, latest)
      : { inRange: [], items: [] }

    let diffFiles = { files: [], core: [], shared: [], ignoredCount: 0, otherCount: 0 }
    let wasmJsonChanges = { changed: false, summary: 'wasm.json 无变化' }
    if (updateAvailable) {
      try {
        const diffText = await fetchText(`${UPSTREAM_REPO_URL}/compare/wasm-workbuddy-v${current}...wasm-workbuddy-v${latest}.diff`, proxies, options)
        diffFiles = parseDiffFiles(diffText)
      } catch {}

      if (baseline.wasmJsonText) {
        try {
          const upstreamWasmJson = await fetchText(
            `https://raw.githubusercontent.com/${UPSTREAM_REPO}/wasm-workbuddy-v${latest}/wasm/workbuddy/wasm.json`,
            proxies,
            options,
          )
          wasmJsonChanges = diffWasmJson(baseline.wasmJsonText, upstreamWasmJson)
        } catch {
          wasmJsonChanges = diffFiles.files.includes('wasm/workbuddy/wasm.json')
            ? { changed: null, summary: 'wasm.json 在变更列表中,请核对' }
            : { changed: false, summary: 'wasm.json 不在变更文件中' }
        }
      }
    }

    const url = updateAvailable
      ? (inRange.find((r) => r.version === latest)?.url || `${UPSTREAM_REPO_URL}/releases/tag/wasm-workbuddy-v${latest}`)
      : `${UPSTREAM_REPO_URL}/releases`
    const state = {
      ok: true,
      stale: false,
      viaGit: gotViaGit,
      current,
      latest,
      updateAvailable,
      checkedAt: now(),
      releases: inRange.map(({ version, url: u, notes }) => ({ version, url: u, notes })),
      notes: items,
      diffFiles,
      wasmJsonChanges,
      compareUrl: compareUrl(current, latest),
      url,
    }
    state.summary = buildSummary(state, { withUrlNote: false })
    await writeJsonFile(cacheFile, state)
    return state
  } catch (err) {
    const reason = compact(err?.message || String(err), 100)
    if (cached && cached.latest) {
      const updateAvailable = compareVersions(cached.latest, current) > 0
      const state = {
        ...cached,
        current,
        ok: false,
        stale: true,
        updateAvailable,
        error: reason,
      }
      state.summary = updateAvailable
        ? buildSummary(state, { withUrlNote: false })
        : `上游检查失败(${reason})，上次缓存最新 v${cached.latest}，本地 v${current}`
      return state
    }
    return { ok: false, stale: false, current, latest: null, updateAvailable: false, error: reason }
  }
}

export function checkUpstream(options = {}) {
  const cacheFile = options.cacheFile || defaultCacheFile
  if (inflight.has(cacheFile)) return inflight.get(cacheFile)
  const p = performCheck(options).finally(() => inflight.delete(cacheFile))
  inflight.set(cacheFile, p)
  return p
}

export async function getCachedOrRefresh(options = {}) {
  const cacheFile = options.cacheFile || defaultCacheFile
  const cached = await readJsonFile(cacheFile)
  if (cached) {
    checkUpstream({ ...options, force: false }).catch(() => {})
    return getCachedState(cacheFile, options.coreDir)
  }
  const maxWaitMs = options.maxWaitMs ?? 3000
  return Promise.race([
    checkUpstream({ ...options, force: false }),
    new Promise((resolve) => {
      const timer = setTimeout(async () => resolve(await getCachedState(cacheFile, options.coreDir)), maxWaitMs)
      timer.unref?.()
    }),
  ])
}

async function getCachedState(cacheFile, coreDir) {
  const cached = await readJsonFile(cacheFile)
  const baseline = await getBaseline({ coreDir })
  if (!cached || !cached.latest) {
    return { ok: false, pending: true, current: baseline.version, latest: null, updateAvailable: false }
  }
  return {
    ...cached,
    current: baseline.version,
    updateAvailable: compareVersions(cached.latest, baseline.version) > 0,
    stale: Boolean(cached.stale),
  }
}

export function upstreamCardAction(state) {
  let label
  let en
  if (state?.pending) {
    label = '正在检查上游内核更新…'
    en = 'Checking upstream core…'
  } else if (state?.updateAvailable && state?.latest) {
    label = `上游内核有新版 v${state.latest}（查看移植）`
    en = `Upstream core v${state.latest} available`
  } else if (state?.ok && !state?.stale && state?.latest) {
    label = `上游内核已最新（v${state.current}）`
    en = `Upstream core up to date (v${state.current})`
  } else {
    label = `检查上游内核更新（当前 v${state?.current || '?'}）`
    en = `Check upstream core (current v${state?.current || '?'})`
  }
  return {
    id: ACTION_ID,
    label: label.slice(0, 40),
    labels: {
      zh: label.slice(0, 40),
      en: en.slice(0, 40),
    },
  }
}

export function upstreamActionResult(state) {
  const current = state.current
  if (state.updateAvailable && state.latest) {
    const url = typeof state.compareUrl === 'string' && state.compareUrl.startsWith('https://')
      ? state.compareUrl
      : compareUrl(current, state.latest)
    return { message: buildSummary(state, { withUrlNote: true }), url }
  }
  if (state.ok && !state.stale && state.latest) {
    return { message: `上游内核已是最新正式版 v${state.latest}（本地内核 v${current}），无需移植。` }
  }
  throw new Error(`上游更新检查失败：${String(state.error || '网络不可用且无缓存').slice(0, 200)}`)
}

export async function notifyUpstreamOnce(client, options = {}) {
  try {
    if (typeof client?.tui?.showToast !== 'function') return false
    const cacheFile = options.cacheFile || defaultCacheFile
    const notifiedFile = path.join(path.dirname(cacheFile), 'upstream-notified.json')
    const state = await checkUpstream(options)
    if (!state.ok || state.stale || !state.updateAvailable || !state.latest) return false
    const notified = await readJsonFile(notifiedFile)
    if (notified?.version === state.latest) return false

    const firstNote = Array.isArray(state.notes) && state.notes.length
      ? compact(state.notes[0].text, 70)
      : ''
    const rawNote = firstNote.replace(/[。；;.]+$/, '')
    const toastMessage = (
      `上游 WorkBuddy 内核 v${state.current} → v${state.latest}` +
      (rawNote ? `：${rawNote}` : '') +
      '。到 WorkBuddy 账号卡片点「上游内核有新版」查看移植清单并打开对比页。'
    ).slice(0, 260)
    await client.tui.showToast({
      body: {
        title: `WorkBuddy 上游内核有新版 v${state.latest}`,
        message: toastMessage,
        variant: 'info',
      },
    })
    await writeJsonFile(notifiedFile, { version: state.latest, at: Date.now() })
    return true
  } catch {
    return false
  }
}
