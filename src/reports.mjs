function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function quantity(value) {
  const number = text(value) ? Number(value) : value
  return Number.isFinite(number) && number >= 0 ? number : undefined
}

function meter(name, remaining, limit) {
  const window = { name, unit: '积分' }
  if (limit > 0 && remaining <= limit) {
    window.limit = limit
    window.amount = limit - remaining
    window.used = window.amount / limit * 100
  } else {
    window.balance = remaining
  }
  return window
}

function addPackages(windows, credits) {
  const total = windows[0]
  for (const pack of credits) {
    const remaining = quantity(pack?.remain)
    if (remaining === undefined) continue
    const detail = meter(text(pack.name) || '积分包', remaining, quantity(pack.total))
    detail.aside = true
    if (pack.daily === true) detail.free = true
    if (pack.startAt > 0) detail.startsAt = pack.startAt
    if (pack.refreshAt > 0) detail.resetsAt = pack.refreshAt
    if (pack.expireAt > 0 && remaining > 0) {
      detail.runsOutAt = pack.expireAt
      detail.runsOut = remaining
      if (total && (!total.runsOutAt || pack.expireAt < total.runsOutAt)) {
        total.runsOutAt = pack.expireAt
        total.runsOut = remaining
      } else if (total && pack.expireAt === total.runsOutAt) {
        total.runsOut += remaining
      }
    }
    windows.push(detail)
  }
}

export function usageCard(report, record) {
  const account = record?.public
  const user = text(account?.name) || text(account?.nickname)
  const subscription = report?.subscription
  const enterprise = report?.kind === 'enterprise'
  const plan = text(subscription?.planName) || (enterprise ? '企业版' : '个人版')
  const kind = subscription?.status === '付费' ? 'subscription' : 'plan'
  const card = { user, plan, kind, windows: [] }
  if (subscription?.expireAt > 0) card.until = subscription.expireAt
  if (report?.unlimited === true) return { ...card, balance: '积分不限量' }

  const remaining = quantity(subscription?.remainQuota) ?? quantity(report?.totalLeft)
  if (remaining === undefined) {
    card.balance = '剩余积分未知'
  } else {
    card.balance = remaining + ' 积分'
    const total = meter('可用积分', remaining, quantity(subscription?.totalQuota))
    if (quantity(report.bonusLeft) > 0) total.free = true
    card.windows.push(total)
  }
  if (Array.isArray(report?.credits)) addPackages(card.windows, report.credits)
  return card
}

const outcomes = ['claimed', 'done', 'ineligible', 'inactive', 'captcha', 'action_required', 'failed']

export function checkinCard(result) {
  if (!outcomes.includes(result?.outcome)) return { outcome: 'failed', message: '签到结果未知' }
  const outcome = result.outcome
  let message = text(result.message) || text(result.msg)
  if (outcome === 'done' && result.alreadyCompleted && result.success) message = '今日已签到'
  const card = { outcome, message }
  if (outcome === 'claimed') {
    const points = text(result.credit).match(/^\+(\d+)\s*积分$/)?.[1]
    card.credit = quantity(result.data?.points) ?? quantity(result.credit) ?? quantity(points) ?? 0
  }
  if (outcome === 'claimed' || outcome === 'done') {
    card.streak = quantity(result.streak) ?? quantity(result.data?.continuousDays) ?? 0
  }
  return card
}
