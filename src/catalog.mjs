import { coreModule, invoke } from './abi.mjs'
import { accountContext } from './account.mjs'
import { run } from './host.mjs'

export const baseURL = 'https://copilot.tencent.com/v2'
const npm = '@ai-sdk/openai-compatible'
const builtins = invoke(coreModule(), 'models.list').models

export function modelMap(rows, providerID = 'workbuddy', url = baseURL) {
  const models = Object.create(null)
  for (const row of rows) {
    const { id, name } = row
    if (!id || Object.hasOwn(Object.prototype, id) || id === 'prototype') continue
    const image = row.kind === 'image'
    const attachment = row.supportsImages === true
    const reasoning = row.supportsReasoning === true || row.onlyReasoning === true
    const input = Number(row.maxInputTokens) || 0
    const output = Number(row.maxOutputTokens) || 0
    const variants = Object.fromEntries((row.reasoningLevels ?? [])
      .filter(level => typeof level === 'string').map(level => [level, { reasoningEffort: level }]))
    const tools = !image && row.supportsToolCall !== false
    models[id] = {
      id, providerID, name: name || id, status: 'active',
      api: { id, url, npm }, limit: { context: input + output, input, output },
      cost: { input: 0, output: 0, cache: { read: 0, write: 0 } }, headers: {}, options: {}, variants,
      reasoning, attachment, tool_call: tools,
      modalities: { input: attachment ? ['text', 'image'] : ['text'], output: [image ? 'image' : 'text'] },
      capabilities: {
        temperature: !image, reasoning, attachment, toolcall: tools,
        input: { text: true, image: attachment }, output: { text: !image, image }
      }
    }
  }
  return models
}

export function configure(config) {
  config.provider ??= {}
  config.provider.workbuddy = {
    name: 'WorkBuddy 国内版', website: 'https://www.workbuddy.cn', api: baseURL, npm,
    models: modelMap(builtins)
  }
}

export async function catalog(context, { local, refresh } = {}) {
  const cached = await run('models.list', {}, context)
  if (local || (!refresh && cached.meta?.remote && Date.now() - cached.meta.refreshed_at < 1_800_000)) return cached
  const next = await run('models.refresh', {}, context)
  if (next.refreshed === false) return next
  return run('models.list', {}, context)
}

export function provider(client) {
  return {
    id: 'workbuddy', localModels: true,
    async models(_provider, { auth, signal, local, refresh } = {}) {
      signal?.throwIfAborted()
      if (!auth?.workbuddyCN) return modelMap(builtins)
      const result = await catalog(accountContext(client, auth, signal), { local, refresh })
      const models = modelMap(result.models)
      if (result.refreshed === false) {
        models[Symbol.for('magpie.fellBack')] = true
        models[Symbol.for('magpie.fellBackWhy')] = result.message || '未能更新 WorkBuddy 模型列表'
      }
      return models
    }
  }
}
