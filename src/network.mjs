const origins = new Set([
  'https://www.workbuddy.cn', 'https://copilot.tencent.com', 'https://www.codebuddy.cn',
  'https://wb.tencentbuddy.com', 'https://static.workbuddy.cn',
  'https://acc-1258344699.cos.accelerate.myqcloud.com'
])

export function network(signal, resources) {
  const requests = new Map()
  let nextID = 0
  let submitted = false

  async function open(params) {
    const url = new URL(params.url)
    if (!origins.has(url.origin) || url.username || url.password) throw new Error('WorkBuddy 请求的域名超出国内版许可范围')
    if (url.pathname.endsWith('/chat/completions')) {
      if (submitted) throw new Error('WorkBuddy 已处理本次请求，请查看首次响应')
      submitted = true
    }
    const headers = new Headers(params.headers)
    for (const key of ['host', 'connection', 'content-length', 'transfer-encoding', 'proxy-authorization']) headers.delete(key)
    const timeout = Math.min(300_000, Math.max(1, params.timeout_ms || 240_000))
    const deadline = AbortSignal.timeout(timeout)
    const body = params.body_resource ? resources.body(params.body_resource)
      : params.body ? Buffer.from(params.body, 'base64') : undefined
    const response = await fetch(url.href, {
      method: params.method, headers, body, redirect: 'error',
      signal: AbortSignal.any([signal, deadline])
    })
    const id = String(++nextID)
    requests.set(id, { reader: response.body?.getReader() })
    const fields = Object.fromEntries(response.headers)
    const raw = [...response.headers].filter(([name]) => name !== 'set-cookie')
    for (const value of response.headers.getSetCookie?.() ?? []) raw.push(['set-cookie', value])
    return { id, status: response.status, headers: fields, headers_raw: raw }
  }

  async function close(id) {
    const stream = requests.get(id)
    requests.delete(id)
    if (stream?.reader) await stream.reader.cancel().catch(() => {})
  }

  async function read(id) {
    const stream = requests.get(id)
    if (!stream) throw new Error('WorkBuddy 网络请求已经结束')
    if (!stream.pending?.length) {
      const part = await stream.reader?.read()
      if (!part || part.done) {
        requests.delete(id)
        return { done: true }
      }
      stream.pending = Buffer.from(part.value.buffer, part.value.byteOffset, part.value.byteLength)
    }
    const data = stream.pending.subarray(0, 65536).toString('base64')
    stream.pending = stream.pending.subarray(65536)
    return { data, done: false }
  }

  return {
    async handle(name, params) {
      try {
        if (name === 'http.open') return await open(params)
        if (name === 'http.read') return await read(params.id)
        if (name === 'http.close') return await close(params.id)
        throw new Error('不支持的请求方式')
      } catch (error) {
        if (signal.aborted) throw signal.reason
        if (error.name === 'TimeoutError') throw Object.assign(new Error('WorkBuddy 网络请求超时'), { status: 504, code: 'timeout' })
        throw new Error('WorkBuddy 国内版网络请求失败，请检查网络和代理设置')
      }
    },
    dispose: () => Promise.allSettled([...requests.keys()].map(close))
  }
}
