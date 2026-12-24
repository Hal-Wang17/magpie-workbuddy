import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { modelMap } from './catalog.mjs'

const id = 'workbuddy-agent2api'
const profileType = 'magpie-workbuddy-agent2api/v1'
const keyPattern = /^[\x21-\x7e]{1,512}$/
const modelPattern = /^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]{0,199}$/
const maxCatalogBytes = 2 * 1024 * 1024
const icon = 'data:image/svg+xml;base64,' + readFileSync(new URL('../assets/logo.svg', import.meta.url)).toString('base64')

function endpoint(options) {
  const port = options?.agent2apiPort ?? 3065
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return null
  return 'http://127.0.0.1:' + port + '/v1'
}

function apiKey(auth) {
  if (auth?.type !== 'api' || typeof auth.key !== 'string' || !keyPattern.test(auth.key)) {
    throw new Error('请在 Magpie 中填写专用于 WorkBuddy 国内版的 Agent2API 网关 Key。')
  }
  return auth.key
}

function statusMessage(status) {
  if (status === 401 || status === 403) return 'Agent2API 拒绝访问，请检查网关 Key 和 WorkBuddy 权限。'
  if (status === 429) return 'Agent2API 限流，请稍后重试。'
  return 'Agent2API 网关请求失败（HTTP ' + status + '）。'
}

async function send(base, key, path, signal, body) {
  if (!base) throw new Error('agent2apiPort 必须是 1024 至 65535 的整数。')
  signal?.throwIfAborted()
  const headers = { authorization: 'Bearer ' + key }
  if (body !== undefined) headers['content-type'] = 'application/json'
  try {
    return await fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST', headers, body, signal,
      redirect: 'error', credentials: 'omit', cache: 'no-store'
    })
  } catch {
    signal?.throwIfAborted()
    throw new Error('无法连接本机 Agent2API，请确认网关已启动、端口正确且未重定向。')
  }
}

async function readCatalog(response, signal) {
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw new Error(statusMessage(response.status))
  }
  const reader = response.body?.getReader()
  const chunks = []
  let size = 0
  try {
    while (reader) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxCatalogBytes) throw new Error()
      chunks.push(value)
    }
    const { data } = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!Array.isArray(data)) throw new Error()
    return data
  } catch {
    await reader?.cancel().catch(() => {})
    signal.throwIfAborted()
    throw new Error('Agent2API 模型目录格式不正确或超过 2 MiB。')
  }
}

async function models(base, key, signal) {
  const timeout = AbortSignal.timeout(8000)
  const active = signal ? AbortSignal.any([signal, timeout]) : timeout
  const response = await send(base, key, '/models', active)
  const rows = await readCatalog(response, active)
  active.throwIfAborted()
  const chat = rows.filter(row => typeof row?.id === 'string' && modelPattern.test(row.id)
    && !row.id.includes('..') && !row.id.includes('//') && row.kind !== 'image'
    && !/(?:^|\/)hunyuan-image-alpha(?:-edit)?$/i.test(row.id))
  const map = modelMap(chat.map(({ id: model }) => ({ id: model })), id, base)
  if (Object.keys(map).length === 0) throw new Error('网关未返回可用对话模型，请检查 Key 的授权范围。')
  return map
}

function failure(status, message, headers) {
  const type = status === 429 ? 'rate_limit_error' : status === 401 || status === 403
    ? 'authentication_error' : status >= 500 ? 'upstream_error' : 'invalid_request_error'
  return Response.json({ error: { message, type, code: status } }, { status, headers })
}

function chatFetch(base, getAuth) {
  return async (input, init) => {
    const request = new Request(input, init)
    const { signal } = request
    signal.throwIfAborted()
    if (!base || request.url !== base + '/chat/completions') return failure(404, '仅支持本机网关的对话接口。')
    if (request.method !== 'POST') return failure(405, '请使用 POST 请求。')
    try {
      const body = await request.text()
      let payload
      try { payload = JSON.parse(body) } catch { return failure(400, '请求不是有效的 JSON。') }
      if (typeof payload?.model !== 'string' || !modelPattern.test(payload.model)
        || !Array.isArray(payload.messages) || !payload.messages.length) {
        return failure(400, '请提供有效的网关模型和 messages。')
      }
      const key = apiKey(await getAuth())
      const result = await send(base, key, '/chat/completions', signal, body)
      const headers = new Headers()
      const retry = result.headers.get('retry-after')
      if (retry && /^\d{1,8}$/.test(retry)) headers.set('retry-after', retry)
      if (!result.ok) {
        await result.body?.cancel().catch(() => {})
        const status = result.status >= 400 && result.status <= 599 ? result.status : 502
        return failure(status, statusMessage(status), headers)
      }
      const type = result.headers.get('content-type')?.split(';')[0].toLowerCase().trim()
      if (!result.body || !['application/json', 'text/event-stream'].includes(type)) {
        await result.body?.cancel().catch(() => {})
        return failure(502, 'Agent2API 返回的不是 JSON 或事件流。')
      }
      headers.set('content-type', type + '; charset=utf-8')
      return new Response(result.body, { status: result.status, headers })
    } catch {
      signal.throwIfAborted()
      return failure(502, '本机 Agent2API 连接失败，请检查网关、端口及专用 Key。')
    }
  }
}

function profileSlots(texts) {
  const slots = new Set()
  if (!texts.length || texts.length > 3) throw new Error()
  for (const text of texts) {
    if (text.length > 1024) throw new Error()
    const profile = JSON.parse(text.replace(/^\uFEFF/, ''))
    if (profile?.type !== profileType || Object.keys(profile).length !== 2
      || !Array.isArray(profile.slots) || profile.slots.length === 0) throw new Error()
    for (const slot of profile.slots) {
      if (![1, 2, 3].includes(slot)) throw new Error()
      slots.add(slot)
    }
  }
  return slots
}

async function importProfiles(base, texts, signal) {
  let slots
  try { slots = profileSlots(texts) } catch {
    return { type: 'failed', error: '只接受插件的无密钥网关配置，不支持 WorkBuddy 账号文件。' }
  }
  const results = []
  const seen = new Set()
  for (const slot of slots) {
    signal?.throwIfAborted()
    const accountId = 'Agent2API ' + slot
    const variable = 'MAGPIE_WB_AGENT2API_KEY_' + slot
    const key = process.env[variable]
    if (!key || !keyPattern.test(key)) {
      results.push({ type: 'failed', accountId, error: '请先为 Magpie 配置专用网关密钥变量 ' + variable + '。' })
      continue
    }
    if (seen.has(key)) continue
    seen.add(key)
    try {
      await models(base, key, signal)
      results.push({ type: 'success', accountId, key, metadata: { agent2apiSlot: slot } })
    } catch {
      signal?.throwIfAborted()
      results.push({ type: 'failed', accountId, error: '网关验证失败，请检查本机端口、专用 Key 及模型权限。' })
    }
  }
  return results
}

export async function Agent2APIGatewayPlugin(_input, options) {
  const base = endpoint(options)
  const catalogs = new Map()
  const auth = {
    ...(options?.agent2api === true ? { provider: id } : {}),
    icon,
    same(left, right) {
      const a = left?.metadata?.agent2apiSlot
      const b = right?.metadata?.agent2apiSlot
      // For manually entered and pre-0.2.1 connections Magpie matches by key.
      if (a == null || b == null) return undefined
      return a === b
    },
    methods: [{ type: 'api', label: 'Agent2API gateway API key', labels: { zh: 'Agent2API 网关专用 API Key' } }],
    importFrom: 'Select the key-free agent2api-profile.json, not a WorkBuddy account export.',
    importFroms: { zh: '选择无密钥的 agent2api-profile.json，不要选择 WorkBuddy 账号文件。' },
    import(texts, { signal } = {}) { return importProfiles(base, texts, signal) },
    async loader(getAuth) {
      if (!base) throw new Error('请检查 agent2apiPort 端口设置。')
      return { baseURL: base, apiKey: id, fetch: chatFetch(base, getAuth) }
    }
  }
  return {
    config(config) {
      // auth.provider is fixed when the host loads this factory. A provider
      // option can refresh model lists, but it cannot register a new auth
      // entry in a running host. Read the package option at factory load.
      if (options?.agent2api !== true) return
      config.provider ??= {}
      config.provider[id] = {
        name: 'WorkBuddy 国内版 · Agent2API 网关', api: base ?? '',
        npm: '@ai-sdk/openai-compatible', models: {}
      }
    },
    provider: {
      id, localModels: true,
      async models(_provider, { auth, local, signal } = {}) {
        if (!auth) return {}
        const key = apiKey(auth)
        const fingerprint = createHash('sha256').update(key).digest('hex')
        if (local) return catalogs.get(fingerprint) ?? {}
        const catalog = await models(base, key, signal)
        catalogs.set(fingerprint, catalog)
        if (catalogs.size > 32) catalogs.delete(catalogs.keys().next().value)
        return catalog
      }
    },
    auth
  }
}
