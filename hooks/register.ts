import type { EngineInterface, Register } from 'claude-code'

const TICK_MS = 30_000
// この時間どのセッションも生存を書いていなければ、全部閉じたかスリープしたとみなす
const AWAY_MS = 5 * 60_000
const REPEAT_MS = 15 * 60_000
const DEFAULT_INTERVAL_MINUTES = 60
const LOG_LIMIT = 1000

const STATUS_TEXT = '筋トレしろ！ (終わったら /workout-done)'
// 要素数がそのまま通知回数の上限になる
const NUDGE_TEXTS = [
  '筋トレしろ！',
  '筋トレは終わった？ 終わったら /workout-done で報告',
  '筋トレは終わった？ これが最後の通知です。終わったら /workout-done で報告',
]

type Report = { at: number; note: string }
// nudges はこのサイクルで通知済みの回数
type Cycle = { startedAt: number; nudges: number; reports: Report[] }

const isCycle = (value: unknown): value is Cycle =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as Cycle).startedAt === 'number' &&
  typeof (value as Cycle).nudges === 'number' &&
  Array.isArray((value as Cycle).reports)

const pad = (n: number) => String(n).padStart(2, '0')

const formatTime = (at: number) => {
  const date = new Date(at)

  return `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const countSameDay = (reports: Report[], at: number) =>
  reports.filter(r => new Date(r.at).toDateString() === new Date(at).toDateString()).length

// 起点からの経過時間に対して、ここまでに出すべき通知の回数を返す
const stageAt = (elapsed: number, intervalMs: number) =>
  elapsed < intervalMs
    ? 0
    : Math.min(NUDGE_TEXTS.length, 1 + Math.floor((elapsed - intervalMs) / REPEAT_MS))

// $ を受け取る関数はファイル直下で宣言する(それ以外は validate が拒否する)
async function nudge($: EngineInterface, stage: number) {
  const text = NUDGE_TEXTS[stage - 1]!

  try {
    const sent = await $.ui.notify(text, { title: 'workout' })

    if (sent.isSent) {
      return
    }
  } catch {
    // 通知を出せない環境では下のトーストに任せる
  }

  $.ui.toast(text, { timeoutMs: 15_000 })
}

async function tick($: EngineInterface, intervalMs: number) {
  try {
    const now = await $.clock.now()
    // 自分の生存を書く前に判定する。先に書くと常に「誰かがいる」ことになる
    const lastSeen = await $.store.get('lastSeen')
    const wasAway = typeof lastSeen !== 'number' || now - lastSeen > AWAY_MS
    const held = await $.store.get('cycle', { isVersioned: true })
    const saved = isCycle(held.value) ? held.value : undefined
    const current =
      saved === undefined || wasAway
        ? { startedAt: now, nudges: 0, reports: saved?.reports ?? [] }
        : saved
    const stage = stageAt(now - current.startedAt, intervalMs)
    const isNewNudge = stage > current.nudges
    const updated = isNewNudge ? { ...current, nudges: stage } : current

    if (updated !== saved) {
      const { isSet } = await $.store.set('cycle', updated, { ifVersion: held.version })

      // 他のセッションが先に書いた。次の回で読み直す
      if (!isSet) {
        return
      }
    }

    // 表示は共有の状態に合わせる。間隔の設定がセッション間でずれても揃う
    $.ui.status(updated.nudges > 0 ? STATUS_TEXT : undefined)
    // 失敗しても、通知の権利を取ったあとの通知は落とさない
    await $.store.set('lastSeen', now).catch(() => undefined)

    if (isNewNudge) {
      await nudge($, stage)
    }
  } catch {
    // 保存のロックが取れないなど。タイマーは止めず次の回でやり直す
  }
}

async function report($: EngineInterface, note: string) {
  const now = await $.clock.now()

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const held = await $.store.get('cycle', { isVersioned: true })
    const past = isCycle(held.value) ? held.value.reports : []
    const reports = [...past, { at: now, note }].slice(-LOG_LIMIT)
    const { isSet } = await $.store.set(
      'cycle',
      { startedAt: now, nudges: 0, reports },
      { ifVersion: held.version },
    )

    if (isSet) {
      await $.store.set('lastSeen', now).catch(() => undefined)
      $.ui.status(undefined)

      return { now, reports }
    }
  }

  return undefined
}

export const register: Register = (on, options) => {
  const configured = Number(options.intervalMinutes)
  const intervalMinutes = configured > 0 ? configured : DEFAULT_INTERVAL_MINUTES
  const intervalMs = intervalMinutes * 60_000

  on('session.start', async ($, e, next) => {
    const started = await next(e)

    // claude -p などの無人実行は、起点を維持するセッションに数えない
    if (!e.isInteractive) {
      return started
    }

    await $.command.register({
      name: 'workout-done',
      description: '筋トレを報告してタイマーをリセットする',
      argumentHint: '[内容]',
      immediate: true,
    })
    await $.command.register({
      name: 'workout-log',
      description: '筋トレの記録を表示する',
      immediate: true,
    })
    $.clock.every(TICK_MS, () => tick($, intervalMs))
    await tick($, intervalMs)

    return started
  })

  on('command.run', { command: 'workout-done' }, async ($, e) => {
    const done = await report($, e.args.trim()).catch(() => undefined)

    if (done === undefined) {
      return { text: '記録できませんでした。もう一度 /workout-done を実行してください。' }
    }

    return {
      text: `記録しました。今日 ${countSameDay(done.reports, done.now)} 回目です。次の通知は ${intervalMinutes} 分後です。`,
    }
  })

  on('command.run', { command: 'workout-log' }, async $ => {
    const saved = await $.store.get('cycle')
    const reports = isCycle(saved) ? saved.reports : []

    if (reports.length === 0) {
      return { text: 'まだ記録がありません。' }
    }

    const rows = reports.slice(-10).map(r => `${formatTime(r.at)}  ${r.note || '(内容なし)'}`)

    return { text: `直近 ${rows.length} 件(全 ${reports.length} 件)\n${rows.join('\n')}` }
  })
}
