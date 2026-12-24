import { createResources } from './resources.mjs'

const inputLimit = 16 * 1024 * 1024

function invalid(message, status = 400) {
  throw Object.assign(new Error(message), { status, code: 'bad_params' })
}

async function parseInput(request, signal) {
  if (!request.body) invalid('WorkBuddy 图片请求正文为空')
  const type = request.headers.get('content-type') || 'application/json'
  const multipart = /^multipart\/form-data\b/i.test(type)
  if (!multipart && !/^(application\/json|text\/plain)\b/i.test(type)) invalid('请提交 JSON 或表单图片请求', 415)
  const tooLarge = () => invalid('WorkBuddy 图片请求正文不得超过16MiB', 413)
  if (Number(request.headers.get('content-length')) > inputLimit) tooLarge()
  let size = 0
  const limited = request.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      size += chunk.byteLength
      if (size > inputLimit) tooLarge()
      controller.enqueue(chunk)
    }
  }), { signal })
  const body = new Response(limited, { headers: { 'content-type': type } })
  try {
    if (!multipart) return await body.json()
    const fields = Object.create(null)
    const references = []
    for (const [key, value] of await body.formData()) {
      if (['image', 'image[]', 'images', 'images[]'].includes(key)) references.push(value)
      else if (typeof value !== 'string' || Object.hasOwn(fields, key)) invalid('不支持的图片表单字段或字段重复')
      else fields[key] = value
    }
    if (references.length) fields.images = references
    return fields
  } catch (error) {
    signal.throwIfAborted()
    if (size > inputLimit) tooLarge()
    if (error?.code === 'bad_params') throw error
    invalid('WorkBuddy 图片请求正文格式无效')
  }
}

export async function imageResponse(request, context, run, edit) {
  const signal = context.signal ? AbortSignal.any([request.signal, context.signal]) : request.signal
  signal.throwIfAborted()
  const input = await parseInput(request, signal)
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('图片请求需要 JSON 对象或表单')
  if (input.stream === true || input.stream === 'true') invalid('WorkBuddy 图片不支持流式响应')
  if (input.mask != null) invalid('WorkBuddy 图片编辑不支持蒙版')
  const resources = createResources()
  const params = await resources.prepare(input)
  if (edit && !params.body.images) invalid('图片编辑需要参考图')
  if (!edit && params.body.images) invalid('请通过图片编辑接口提交参考图')
  signal.throwIfAborted()
  const output = await run(edit ? 'images.edit' : 'images.generate', params, Object.assign(Object.create(context), { resources, signal }))
  return Response.json(resources.result(output))
}
