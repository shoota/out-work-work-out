import type { EngineInterface, Register } from 'claude-code'

const TICK_MS = 30_000
// この時間どのセッションも生存を書いていなければ、全部閉じたかスリープしたとみなす
const AWAY_MS = 5 * 60_000
const REPEAT_MS = 15 * 60_000
const DEFAULT_INTERVAL_MINUTES = 60
const LOG_LIMIT = 1000

// 表示と最初の通知の文言。設定の message で差し替えられる
const DEFAULT_MESSAGE = 'Go work out!'
const STATUS_HINT = "(run /workout-done when you're done)"
const FOLLOW_UP_TEXTS = [
  'Done with your workout? Report it with /workout-done',
  'Done with your workout? This is the last reminder. Report it with /workout-done',
]
// 最初の通知と追いかけの通知を合わせた回数が上限
const MAX_NUDGES = 1 + FOLLOW_UP_TEXTS.length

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
    : Math.min(MAX_NUDGES, 1 + Math.floor((elapsed - intervalMs) / REPEAT_MS))

// $ を受け取る関数はファイル直下で宣言する(それ以外は validate が拒否する)
async function nudge($: EngineInterface, text: string) {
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

async function tick($: EngineInterface, intervalMs: number, message: string) {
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
    $.ui.status(updated.nudges > 0 ? `${message} ${STATUS_HINT}` : undefined)
    // 失敗しても、通知の権利を取ったあとの通知は落とさない
    await $.store.set('lastSeen', now).catch(() => undefined)

    if (isNewNudge) {
      await nudge($, stage === 1 ? message : FOLLOW_UP_TEXTS[stage - 2]!)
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
  const configuredMessage = typeof options.message === 'string' ? options.message.trim() : ''
  const message = configuredMessage || DEFAULT_MESSAGE

  on('session.start', async ($, e, next) => {
    const started = await next(e)

    // claude -p などの無人実行は、起点を維持するセッションに数えない
    if (!e.isInteractive) {
      return started
    }

    await $.command.register({
      name: 'workout-done',
      description: 'Report a workout and reset the timer',
      argumentHint: '[note]',
      immediate: true,
    })
    await $.command.register({
      name: 'workout-log',
      description: 'Show your workout records',
      immediate: true,
    })
    $.clock.every(TICK_MS, () => tick($, intervalMs, message))
    await tick($, intervalMs, message)

    return started
  })

  on('command.run', { command: 'workout-done' }, async ($, e) => {
    const done = await report($, e.args.trim()).catch(() => undefined)

    if (done === undefined) {
      return { text: 'Could not record it. Run /workout-done again.' }
    }

    return {
      text: `Recorded. Workouts today: ${countSameDay(done.reports, done.now)}. Next notification in ${intervalMinutes} min.`,
    }
  })

  on('command.run', { command: 'workout-log' }, async $ => {
    const saved = await $.store.get('cycle')
    const reports = isCycle(saved) ? saved.reports : []

    if (reports.length === 0) {
      return { text: 'No records yet.' }
    }

    const rows = reports.slice(-10).map(r => `${formatTime(r.at)}  ${r.note || '(no note)'}`)

    return { text: `Latest records: ${rows.length} of ${reports.length}\n${rows.join('\n')}` }
  })
}
