import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const START = new Date(2026, 11, 3, 10, 0).getTime()

const SESSION = { cwd: '/', surface: 'terminal', isInteractive: true } as const
// コマンドを人が打ったときの付帯情報
const TYPED = {
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 100 },
} as const

// プラグインの下にいるエンジン役。store は競合と失敗を起こせるように自前で持つ
function world(on: On, entries: Record<string, unknown> = {}) {
  const clock = mock.clock(on, { now: START })
  const data = new Map<string, unknown>(Object.entries(entries))
  const versions = new Map<string, number>(Object.keys(entries).map(key => [key, 1]))
  const seen = {
    status: undefined as string | undefined,
    notices: [] as string[],
    toasts: [] as string[],
    commands: [] as string[],
    isLocked: false,
    isOutrun: false,
    hasChannel: true,
  }

  const put = (key: string, value: unknown) => {
    data.set(key, value)
    versions.set(key, (versions.get(key) ?? 0) + 1)
  }

  on('store.get', (_, e) => {
    const value = data.get(e.key)

    return e.isVersioned ? { value, version: versions.get(e.key) ?? 0 } : { value }
  })
  on('store.set', (_, e) => {
    if (seen.isLocked) {
      return { deny: 'locked' }
    }

    if (e.ifVersion === undefined) {
      put(e.key, e.value)

      return { value: undefined }
    }

    // 読んでから書くまでの間に、別のセッションが同じ通知を取った
    if (seen.isOutrun) {
      seen.isOutrun = false
      put(e.key, e.value)

      return { value: { isSet: false, version: versions.get(e.key)! } }
    }

    const version = versions.get(e.key) ?? 0

    if (e.ifVersion !== version) {
      return { value: { isSet: false, version } }
    }

    put(e.key, e.value)

    return { value: { isSet: true, version: version + 1 } }
  })
  on('ui.status', (_, e) => {
    seen.status = e.text

    return { value: undefined }
  })
  on('ui.notify', (_, e) => {
    if (!seen.hasChannel) {
      return { value: { isSent: false, reason: 'no-channel' } }
    }

    seen.notices.push(e.text)

    return { value: { isSent: true, channel: 'iterm2' } }
  })
  on('ui.toast', (_, e) => {
    seen.toasts.push(e.text)

    return { value: undefined }
  })
  on('command.register', (_, e) => {
    seen.commands.push(e.name)

    return { value: { command: e.name } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  return { clock, data, seen, put }
}

const cycle = (startedAt: number, nudges: number, reports: unknown[] = []) => ({
  startedAt,
  nudges,
  reports,
})

test('間隔が過ぎると表示し、通知は 0・15・30 分後の 3 回だけ', { timeoutMs: 30_000 }, async ($, on) => {
  const { clock, seen } = world(on)
  await $.session.start(SESSION)

  await clock.advance(59 * MINUTE)
  expect(seen.status).toBe(undefined)
  expect(seen.notices.length).toBe(0)

  await clock.advance(1 * MINUTE)
  expect(seen.status).toMatch(/Go work out!/)
  expect(seen.notices.length).toBe(1)

  await clock.advance(14 * MINUTE)
  expect(seen.notices.length).toBe(1)
  await clock.advance(1 * MINUTE)
  expect(seen.notices.length).toBe(2)
  await clock.advance(15 * MINUTE)
  expect(seen.notices.length).toBe(3)

  await clock.advance(3 * HOUR)
  expect(seen.notices.length).toBe(3)
  expect(seen.status).toMatch(/Go work out!/)
})

test('生きているセッションがなかったら起点を取り直し、記録は残す', async ($, on) => {
  const reports = [{ at: START - 20 * HOUR, note: 'スクワット' }]
  const { data, seen } = world(on, {
    cycle: cycle(START - 20 * HOUR, 3, reports),
    lastSeen: START - 10 * HOUR,
  })
  await $.session.start(SESSION)

  expect(seen.status).toBe(undefined)
  expect(seen.notices.length).toBe(0)
  expect(data.get('cycle')).toEqual(cycle(START, 0, reports))
})

test('あとから開いたセッションは、動いているタイマーを引き継ぐ', async ($, on) => {
  const { clock, seen } = world(on, {
    cycle: cycle(START - 59 * MINUTE, 0),
    lastSeen: START - 10_000,
  })
  await $.session.start(SESSION)
  expect(seen.status).toBe(undefined)

  await clock.advance(1 * MINUTE)
  expect(seen.status).toMatch(/Go work out!/)
  expect(seen.notices.length).toBe(1)
})

test('通知済みなら表示だけして、通知は重ねない', async ($, on) => {
  const { seen } = world(on, {
    cycle: cycle(START - 61 * MINUTE, 1),
    lastSeen: START - 10_000,
  })
  await $.session.start(SESSION)

  expect(seen.status).toMatch(/Go work out!/)
  expect(seen.notices.length).toBe(0)
})

test('通知の権利を取り損ねたセッションは通知しない', async ($, on) => {
  const { clock, seen } = world(on, {
    cycle: cycle(START - 60 * MINUTE, 0),
    lastSeen: START - 10_000,
  })
  seen.isOutrun = true
  await $.session.start(SESSION)
  expect(seen.notices.length).toBe(0)

  await clock.advance(1 * MINUTE)
  expect(seen.status).toMatch(/Go work out!/)
  expect(seen.notices.length).toBe(0)
})

test('保存に失敗してもタイマーは止まらない', async ($, on) => {
  const { clock, seen } = world(on, {
    cycle: cycle(START - 59 * MINUTE, 0),
    lastSeen: START - 10_000,
  })
  await $.session.start(SESSION)

  seen.isLocked = true
  await clock.advance(2 * MINUTE)
  expect(seen.notices.length).toBe(0)

  seen.isLocked = false
  await clock.advance(1 * MINUTE)
  expect(seen.notices.length).toBe(1)
})

test('報告すると表示が消えて記録され、そこから数え直す', { timeoutMs: 30_000 }, async ($, on) => {
  const { clock, data, seen } = world(on, {
    cycle: cycle(START - 100 * MINUTE, 3),
    lastSeen: START - 10_000,
  })
  await $.session.start(SESSION)
  expect(seen.status).toMatch(/Go work out!/)
  expect(seen.commands).toEqual(['workout-done', 'workout-log'])

  const done = await $.command.run({ ...TYPED, command: 'workout-done', args: 'スクワット30回' })
  expect(done.text).toMatch(/Workouts today: 1\./)
  expect(seen.status).toBe(undefined)
  expect(data.get('cycle')).toEqual(cycle(START, 0, [{ at: START, note: 'スクワット30回' }]))

  const log = await $.command.run({ ...TYPED, command: 'workout-log', args: '' })
  expect(log.text).toMatch(/12\/3 10:00 {2}スクワット30回/)

  await clock.advance(59 * MINUTE)
  expect(seen.notices.length).toBe(0)
  await clock.advance(1 * MINUTE)
  expect(seen.notices.length).toBe(1)
})

test('別のセッションでの報告は、次のチェックで反映される', async ($, on) => {
  const { clock, seen, put } = world(on, {
    cycle: cycle(START - 61 * MINUTE, 1),
    lastSeen: START - 10_000,
  })
  await $.session.start(SESSION)
  expect(seen.status).toMatch(/Go work out!/)

  put('cycle', cycle(START, 0))
  await clock.advance(30_000)
  expect(seen.status).toBe(undefined)
})

test('通知を出せない環境ではトーストにする', async ($, on) => {
  const { seen } = world(on, {
    cycle: cycle(START - 60 * MINUTE, 0),
    lastSeen: START - 10_000,
  })
  seen.hasChannel = false
  await $.session.start(SESSION)

  expect(seen.toasts).toEqual(['Go work out!'])
})

test('無人実行のセッションは何もしない', async ($, on) => {
  const { clock, data, seen } = world(on)
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  await clock.advance(2 * HOUR)

  expect(seen.commands.length).toBe(0)
  expect(data.size).toBe(0)
})

test('間隔は設定で変えられる', { options: { intervalMinutes: 1 } }, async ($, on) => {
  const { clock, seen } = world(on)
  await $.session.start(SESSION)

  await clock.advance(1 * MINUTE)
  expect(seen.notices.length).toBe(1)
})

test(
  '文言は設定で変えられ、追いかけの通知は固定のまま',
  { options: { message: 'Do 20 squats!' } },
  async ($, on) => {
    const { clock, seen } = world(on, {
      cycle: cycle(START - 60 * MINUTE, 0),
      lastSeen: START - 10_000,
    })
    await $.session.start(SESSION)
    expect(seen.status).toBe("Do 20 squats! (run /workout-done when you're done)")
    expect(seen.notices).toEqual(['Do 20 squats!'])

    await clock.advance(15 * MINUTE)
    expect(seen.notices[1]).toMatch(/Done with your workout\?/)
  },
)

test('文言が空白だけなら既定の文言にする', { options: { message: '   ' } }, async ($, on) => {
  const { seen } = world(on, {
    cycle: cycle(START - 60 * MINUTE, 0),
    lastSeen: START - 10_000,
  })
  await $.session.start(SESSION)

  expect(seen.status).toBe("Go work out! (run /workout-done when you're done)")
  expect(seen.notices).toEqual(['Go work out!'])
})

test('実行中にスリープから戻ったら、起点を取り直して表示を消す', async ($, on) => {
  const { clock, data, seen, put } = world(on, {
    cycle: cycle(START - 61 * MINUTE, 1),
    lastSeen: START - 10_000,
  })
  await $.session.start(SESSION)
  expect(seen.status).toMatch(/Go work out!/)

  // 眠っていた間は誰も生存を書いていない
  put('lastSeen', START - 10 * HOUR)
  await clock.advance(30_000)
  expect(seen.status).toBe(undefined)
  expect(data.get('cycle')).toEqual(cycle(START + 30_000, 0))
})

test('設定の間隔が長いセッションも、通知済みの状態なら表示する', async ($, on) => {
  const { seen } = world(on, {
    cycle: cycle(START - 2 * MINUTE, 1),
    lastSeen: START - 10_000,
  })
  await $.session.start(SESSION)

  expect(seen.status).toMatch(/Go work out!/)
  expect(seen.notices.length).toBe(0)
})
