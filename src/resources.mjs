const MiB = 1024 * 1024
const chunkSize = 64 * 1024
const bodyMime = 'application/octet-stream'
const imageTypes = ['image/png', 'image/jpeg', 'image/webp']

function fail(message, status = 502, code = 'bad_params') {
  throw Object.assign(new Error(message), { status, code })
}

async function referenceURL(input) {
  const value = input?.image_url?.url ?? input?.image_url ?? input
  if (value instanceof Blob) {
    if (!value.size) fail('参考图文件为空', 400)
    if (value.size > 10 * MiB) fail('单张参考图不得超过10MiB', 413)
    const bytes = Buffer.from(await value.arrayBuffer())
    let mime = value.type
    if (!mime || mime === bodyMime) {
      if (bytes.toString('hex', 0, 8) === '89504e470d0a1a0a') mime = 'image/png'
      else if (bytes.toString('hex', 0, 3) === 'ffd8ff') mime = 'image/jpeg'
      else if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') mime = 'image/webp'
      else fail('参考图必须是 PNG、JPEG 或 WebP', 400)
    }
    return 'data:' + mime + ';base64,' + bytes.toString('base64')
  }
  if (typeof value !== 'string' || !value.startsWith('data:')) {
    fail('参考图需要上传文件或提供内联 data URL', 400)
  }
  return value
}

async function prepare(input) {
  const { image, images, 'image[]': files, ...body } = input
  if (typeof body.n === 'string' && /^\d+$/.test(body.n)) body.n = Number(body.n)
  if ([images, image, files].filter(value => value != null).length > 1) fail('请仅使用一个参考图字段', 400)
  const references = images ?? image ?? files
  if (references != null) {
    const list = Array.isArray(references) ? references : [references]
    if (!list.length || list.length > 16) fail('参考图需为1至16张', 400)
    let total = 0
    body.images = []
    for (const reference of list) {
      const url = await referenceURL(reference)
      total += Buffer.byteLength(url)
      if (total > 14 * MiB) fail('参考图内联数据总大小不得超过14MiB', 413)
      body.images.push({ image_url: url })
    }
  }
  return { body }
}

function publicURL(url) {
  const parsed = typeof url === 'string' && url.length <= 16384 && URL.canParse(url) ? new URL(url) : null
  if (parsed?.protocol !== 'https:' || parsed.username || parsed.password || parsed.port ||
      !/(^|\.)(workbuddy\.cn|tencent\.com|tencentbuddy\.com|myqcloud\.com|qpic\.cn)$/.test(parsed.hostname)) {
    fail('WorkBuddy 图片地址不是受支持的 HTTPS 图片来源')
  }
  return parsed.href
}

export function createResources() {
  const resources = new Map()
  let serial = 0
  let total = 0

  function get(id) {
    const resource = resources.get(id)
    if (!resource) fail('WorkBuddy 资源不存在')
    return resource
  }

  function body(id) {
    const resource = get(id)
    if (!resource.bytes) fail('WorkBuddy 资源尚未封存或仅含链接')
    return resource.bytes
  }

  async function handle(name, params) {
    if (name === 'resource.create' || name === 'resource.fetch_public') {
      if (resources.size >= 16) fail('WorkBuddy 资源数量超限', 413, 'plugin_resource_limit')
      const id = String(++serial)
      if (name === 'resource.fetch_public') {
        resources.set(id, { url: publicURL(params.url), size: 0 })
      } else {
        const { mime } = params
        if (mime !== bodyMime && !imageTypes.includes(mime)) fail('WorkBuddy 资源格式无效')
        resources.set(id, { mime, size: 0, chunks: [] })
      }
      return { id }
    }
    const { id } = params
    const resource = get(id)
    switch (name) {
      case 'resource.append': {
        if (!resource.chunks) fail('WorkBuddy 资源已封存')
        if (typeof params.data !== 'string' || params.data.length > Math.ceil(chunkSize / 3) * 4) fail('WorkBuddy 资源分片无效')
        const bytes = Buffer.from(params.data, 'base64')
        if (bytes.length > chunkSize || bytes.toString('base64') !== params.data) fail('WorkBuddy 资源分片无效')
        if (total + bytes.length > 128 * MiB) fail('WorkBuddy 资源大小超限', 413, 'plugin_resource_limit')
        if (bytes.length) resource.chunks.push(bytes)
        resource.size += bytes.length
        total += bytes.length
        return null
      }
      case 'resource.seal': {
        if (resource.chunks) {
          resource.bytes = Buffer.concat(resource.chunks, resource.size)
          delete resource.chunks
        }
        return { id, size: resource.size, mime: resource.mime }
      }
      case 'resource.read': {
        const { offset = 0, length = chunkSize } = params
        if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 0 || length > chunkSize) {
          fail('WorkBuddy 资源读取范围无效')
        }
        return { data: body(id).subarray(offset, offset + length).toString('base64') }
      }
      case 'resource.remove':
        total -= resource.size
        resources.delete(id)
        return null
      default:
        fail('不支持的 WorkBuddy 资源操作')
    }
  }

  function result(output) {
    const data = output.data.map(({ resource: id, ...row }) => {
      const resource = get(id)
      if (resource.url) return { ...row, url: resource.url }
      if (!imageTypes.includes(resource.mime)) fail('WorkBuddy 图片资源格式无效')
      return { ...row, b64_json: body(id).toString('base64') }
    })
    return { ...output, data }
  }

  return { handle, body, prepare, result }
}
