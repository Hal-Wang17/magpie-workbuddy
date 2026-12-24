import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { accountContext, sameAccount, toAuth, toLogin } from './account.mjs'
import { baseURL, configure, provider } from './catalog.mjs'
import { run } from './host.mjs'
import { browserMethod } from './login.mjs'
import { usageCard, checkinCard } from './reports.mjs'
import { workbuddyFetch } from './request.mjs'

export { Agent2APIGatewayPlugin } from './gateway.mjs'

const icon = 'data:image/svg+xml;base64,' + readFileSync(new URL('../assets/logo.svg', import.meta.url)).toString('base64')
const rewards = new Map([['gift', '新手礼包'], ['compensation', '活动补偿']])

export async function WorkBuddyPlugin({ client } = {}) {
  async function current(getAuth, signal) {
    signal?.throwIfAborted()
    return accountContext(client, await getAuth(), signal)
  }

  return {
    config: configure,
    provider: provider(client),
    'chat.headers'({ model, sessionID }, { headers }) {
      if (model?.providerID !== 'workbuddy' || typeof sessionID !== 'string' || !sessionID) return
      // Magpie passes its session ID to this hook, outside the fetch request.
      headers['x-magpie-session'] = createHash('sha256').update(sessionID).digest('hex')
    },
    auth: {
      provider: 'workbuddy',
      icon,
      methods: [browserMethod(run, toLogin)],
      same: sameAccount,
      async loader(getAuth) {
        return {
          baseURL, apiKey: 'workbuddy',
          fetch: workbuddyFetch(signal => current(getAuth, signal))
        }
      },
      async refresh(auth) {
        const context = accountContext(client, auth, undefined, true)
        await run('token.refresh', {}, context)
        return toAuth(context.record)
      },
      async usage(getAuth, _provider, { signal } = {}) {
        const context = await current(getAuth, signal)
        const report = await run('usage.query', {}, context)
        const card = usageCard(report, context.record)
        if (report.kind !== 'enterprise') {
          const status = await run('claim.status', {}, context)
          card.actions = status.tasks.filter(task => rewards.has(task.key) && !task.done && !task.blocked)
            .map(({ key }) => ({ id: key, label: '领取' + rewards.get(key),
              confirm: '是否向 WorkBuddy 申请领取' + rewards.get(key) + '？资格和金额以官方结果为准。' }))
        }
        return card
      },
      async checkin(getAuth, _provider, { signal } = {}) {
        const context = await current(getAuth, signal)
        return checkinCard(await run('checkin.claim', {}, context))
      },
      async action(getAuth, _provider, { id, signal }) {
        if (!rewards.has(id)) throw new Error('不支持的 WorkBuddy 操作')
        const context = await current(getAuth, signal)
        const result = await run('claim', { claim: id }, context)
        const message = result.message || result.msg || '请在 WorkBuddy 核对领取结果'
        if (result.outcome === 'failed') throw new Error(message)
        return { message }
      }
    },
    search: {
      workbuddy: {
        name: 'WorkBuddy 国内版', auth: 'workbuddy',
        async execute({ query, count }, { getAuth, abort }) {
          const context = await current(getAuth, abort)
          const payload = { query, max_results: count > 0 ? Math.min(10, count) : 10 }
          const result = await run('admin.action', { action: 'web-search.search', payload }, context)
          return result.sources.map(({ title, url, content, publishedDate }) =>
            ({ title, url, text: content, age: publishedDate ?? '' }))
        }
      }
    }
  }
}

export default WorkBuddyPlugin
