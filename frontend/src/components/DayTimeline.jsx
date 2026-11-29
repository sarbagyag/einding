import { useEffect, useMemo, useRef, useState } from 'react'
import { addDays, startOfDay } from '../hooks/useDayPlan'
import { formatHours } from '../format'

export const TASK_DRAG_TYPE = 'application/x-einding-task'

const HOUR_PX = 64
const PX_PER_MIN = HOUR_PX / 60
const SNAP_MIN = 15
const DAY_MIN = 24 * 60
const DEFAULT_BLOCK_MIN = 60
// Left gutter for hour labels, and the lane of "actually done" sessions.
const GUTTER_PX = 52
const LANE_PX = 10

// Muted hues that sit well on the dark surface; a task always maps to the same one.
const PALETTE = [
  [124, 106, 247], // violet (accent)
  [56, 189, 248], // sky
  [52, 211, 153], // emerald
  [251, 191, 36], // amber
  [244, 114, 182], // pink
  [45, 212, 191], // teal
  [251, 146, 60], // orange
]

function colorFor(taskId) {
  let h = 0
  for (let i = 0; i < taskId.length; i++) h = (h * 31 + taskId.charCodeAt(i)) >>> 0
  return PALETTE[h % PALETTE.length]
}

const rgba = ([r, g, b], a) => `rgba(${r}, ${g}, ${b}, ${a})`
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
const snap = (min) => Math.round(min / SNAP_MIN) * SNAP_MIN

// Minutes since the day's local midnight, clamped to the day (so a block that
// spills over midnight still draws, just cut at the edge).
function minutesInDay(iso, day) {
  const d = new Date(iso)
  if (d <= day) return 0
  if (d >= addDays(day, 1)) return DAY_MIN
  return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60
}

function minutesToISO(day, min) {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, min).toISOString()
}

function labelForMinutes(min) {
  const h = Math.floor(min / 60) % 24
  const m = Math.round(min % 60)
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

function dayTitle(day) {
  const today = startOfDay(new Date())
  const diff = Math.round((day - today) / 86400000)
  const rel = diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : diff === -1 ? 'Yesterday' : null
  const date = day.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })
  return rel ? `${rel} · ${date}` : date
}

// Google-Calendar-style side-by-side layout for overlapping items: each
// cluster of mutually-overlapping items splits its width into columns.
function layoutColumns(items) {
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end)
  let cluster = []
  let columns = []
  let clusterEnd = -1
  const flush = () => {
    for (const it of cluster) it.cols = columns.length
    cluster = []
    columns = []
  }
  for (const it of sorted) {
    if (it.start >= clusterEnd) {
      flush()
      clusterEnd = -1
    }
    let col = columns.findIndex((end) => end <= it.start)
    if (col === -1) {
      col = columns.length
      columns.push(it.end)
    } else {
      columns[col] = it.end
    }
    it.col = col
    cluster.push(it)
    clusterEnd = Math.max(clusterEnd, it.end)
  }
  flush()
  return sorted
}

// Seconds of `sessions` (of one task) that fall inside [startMs, endMs).
function overlapStats(sessions, taskId, startMs, endMs) {
  let count = 0
  let seconds = 0
  for (const s of sessions) {
    if (s.taskId !== taskId) continue
    const a = Math.max(startMs, new Date(s.startedAt).getTime())
    const b = Math.min(endMs, new Date(s.endedAt).getTime())
    if (b > a) {
      count++
      seconds += (b - a) / 1000
    }
  }
  return { count, seconds }
}

function PlayIcon() {
  return (
    <svg viewBox="0 0 16 16" className="h-3 w-3" fill="currentColor">
      <path d="M4 2.5v11a.5.5 0 0 0 .76.43l9-5.5a.5.5 0 0 0 0-.86l-9-5.5A.5.5 0 0 0 4 2.5Z" />
    </svg>
  )
}

export default function DayTimeline({
  day,
  onChangeDay,
  tasks,
  plan,
  activeTaskId,
  isRunning,
  liveSession,
  onFocusTask,
  onCreateTask,
  onError,
}) {
  const scrollRef = useRef(null)
  const gridRef = useRef(null)
  const dragRef = useRef(null)
  const [drag, setDrag] = useState(null) // live move/resize of a block
  const [dropAt, setDropAt] = useState(null) // minutes, while a task hovers
  const [picker, setPicker] = useState(null) // { min } for click-to-schedule
  const [pickerName, setPickerName] = useState('')
  const [selectedId, setSelectedId] = useState(null)
  const [now, setNow] = useState(() => new Date())

  const isToday = startOfDay(now).getTime() === day.getTime()
  const nowMin = now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60
  const taskById = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks])

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30000)
    return () => clearInterval(id)
  }, [])

  // Jump to "now" (or the morning on other days) whenever the day changes.
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const target = startOfDay(new Date()).getTime() === day.getTime()
      ? new Date().getHours() * 60 - 90
      : 7 * 60
    el.scrollTop = Math.max(0, target * PX_PER_MIN)
    setPicker(null)
    setSelectedId(null)
  }, [day])

  useEffect(() => {
    if (!picker && !selectedId) return
    const onKey = (e) => {
      if (e.key === 'Escape') {
        setPicker(null)
        setSelectedId(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [picker, selectedId])

  const dayStartMs = day.getTime()
  const dayEndMs = addDays(day, 1).getTime()

  const laidOut = useMemo(() => {
    const items = plan.blocks
      .filter((b) => taskById.has(b.taskId))
      .map((b) => {
        const d = drag && drag.id === b.id ? drag : null
        const start = d ? d.start : minutesInDay(b.startAt, day)
        const end = d ? d.end : minutesInDay(b.endAt, day)
        return { block: b, start, end: Math.max(end, start + SNAP_MIN / 2) }
      })
    return layoutColumns(items)
  }, [plan.blocks, taskById, drag, day])

  const sessionBars = useMemo(() => {
    const bars = plan.sessions.map((s) => ({
      key: s.id,
      taskId: s.taskId,
      start: minutesInDay(s.startedAt, day),
      end: minutesInDay(s.endedAt, day),
      seconds: s.durationSeconds,
      live: false,
    }))
    if (liveSession) {
      const start = minutesInDay(liveSession.startAt, day)
      const end = minutesInDay(liveSession.endAt, day)
      if (end > start) {
        bars.push({ key: 'live', taskId: liveSession.taskId, start, end, seconds: 0, live: true })
      }
    }
    return bars
  }, [plan.sessions, liveSession, day])

  // Per-task totals for the day: sessions, focused time, planned time.
  const summary = useMemo(() => {
    const byTask = new Map()
    const get = (id) => {
      if (!byTask.has(id)) byTask.set(id, { taskId: id, sessions: 0, seconds: 0, planned: 0 })
      return byTask.get(id)
    }
    for (const s of plan.sessions) {
      if (!taskById.has(s.taskId)) continue
      const row = get(s.taskId)
      const a = Math.max(dayStartMs, new Date(s.startedAt).getTime())
      const b = Math.min(dayEndMs, new Date(s.endedAt).getTime())
      if (b > a) {
        row.sessions++
        row.seconds += (b - a) / 1000
      }
    }
    for (const b of plan.blocks) {
      if (!taskById.has(b.taskId)) continue
      get(b.taskId).planned += (minutesInDay(b.endAt, day) - minutesInDay(b.startAt, day)) * 60
    }
    const rows = [...byTask.values()].sort((a, b) => b.seconds - a.seconds || b.planned - a.planned)
    const totals = rows.reduce(
      (acc, r) => ({
        sessions: acc.sessions + r.sessions,
        seconds: acc.seconds + r.seconds,
        planned: acc.planned + r.planned,
      }),
      { sessions: 0, seconds: 0, planned: 0 },
    )
    return { rows, totals }
  }, [plan.sessions, plan.blocks, taskById, day, dayStartMs, dayEndMs])

  const minutesFromClientY = (clientY) => {
    const rect = gridRef.current.getBoundingClientRect()
    return (clientY - rect.top) / PX_PER_MIN
  }

  const schedule = async (taskId, startMin, lengthMin = DEFAULT_BLOCK_MIN) => {
    const start = clamp(startMin, 0, DAY_MIN - SNAP_MIN)
    const end = Math.min(DAY_MIN, start + lengthMin)
    try {
      const created = await plan.createBlock(taskId, minutesToISO(day, start), minutesToISO(day, end))
      setSelectedId(created.id)
    } catch {
      onError("Couldn't schedule the task — check your connection.")
    }
  }

  // ---- dragging tasks in from the list -------------------------------------

  const isTaskDrag = (e) => Array.from(e.dataTransfer.types || []).includes(TASK_DRAG_TYPE)

  const handleDragOver = (e) => {
    if (!isTaskDrag(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    const start = clamp(Math.floor(minutesFromClientY(e.clientY) / SNAP_MIN) * SNAP_MIN, 0, DAY_MIN - DEFAULT_BLOCK_MIN)
    if (start !== dropAt) setDropAt(start)
  }

  const handleDragLeave = (e) => {
    if (!gridRef.current?.contains(e.relatedTarget)) setDropAt(null)
  }

  const handleDrop = (e) => {
    if (!isTaskDrag(e)) return
    e.preventDefault()
    const taskId = e.dataTransfer.getData(TASK_DRAG_TYPE)
    const start = dropAt
    setDropAt(null)
    if (taskId && start != null && taskById.has(taskId)) schedule(taskId, start)
  }

  // ---- moving / resizing blocks ----------------------------------------------

  const beginBlockDrag = (e, b, mode) => {
    if (e.button !== undefined && e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    setPicker(null)
    const start = minutesInDay(b.startAt, day)
    const end = minutesInDay(b.endAt, day)
    const initial = {
      id: b.id,
      mode,
      originY: e.clientY,
      originScroll: scrollRef.current?.scrollTop ?? 0,
      origStart: start,
      origEnd: end,
      start,
      end,
      moved: false,
    }
    dragRef.current = initial
    setDrag(initial)

    const onMove = (ev) => {
      const d = dragRef.current
      if (!d) return
      const dy = ev.clientY - d.originY + ((scrollRef.current?.scrollTop ?? 0) - d.originScroll)
      const moved = d.moved || Math.abs(dy) > 4
      const delta = snap(dy / PX_PER_MIN)
      let next
      if (mode === 'move') {
        const len = d.origEnd - d.origStart
        const s = clamp(snap(d.origStart + delta), 0, DAY_MIN - len)
        next = { ...d, moved, start: s, end: s + len }
      } else {
        next = { ...d, moved, end: clamp(snap(d.origEnd + delta), d.origStart + SNAP_MIN, DAY_MIN) }
      }
      dragRef.current = next
      setDrag(next)
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      const d = dragRef.current
      dragRef.current = null
      setDrag(null)
      if (!d) return
      if (!d.moved) {
        if (mode === 'move') setSelectedId((cur) => (cur === d.id ? null : d.id))
        return
      }
      if (d.start !== d.origStart || d.end !== d.origEnd) {
        plan
          .updateBlock(d.id, minutesToISO(day, d.start), minutesToISO(day, d.end))
          .catch(() => onError("Couldn't move the block — check your connection."))
      }
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  const handleDelete = (id) => {
    setSelectedId(null)
    plan.deleteBlock(id).catch(() => onError("Couldn't remove the block — check your connection."))
  }

  // ---- click an empty slot to schedule (works on touch, too) ---------------

  const handleBackgroundClick = (e) => {
    if (selectedId) {
      setSelectedId(null)
      return
    }
    const min = clamp(Math.floor(minutesFromClientY(e.clientY) / 30) * 30, 0, DAY_MIN - 30)
    setPickerName('')
    setPicker((cur) => (cur && cur.min === min ? null : { min }))
  }

  const pickTask = (taskId) => {
    const min = picker.min
    setPicker(null)
    schedule(taskId, min)
  }

  const handlePickerCreate = async (e) => {
    e.preventDefault()
    const name = pickerName.trim()
    if (!name) return
    const min = picker.min
    setPicker(null)
    const created = await onCreateTask(name)
    if (created) schedule(created.id, min)
  }

  const currentBlock = isToday
    ? laidOut.find((it) => it.start <= nowMin && nowMin < it.end && it.block.taskId !== activeTaskId)
    : null

  return (
    <section className="mt-10 flex flex-col lg:mt-0">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3 px-1">
        <div className="flex items-center gap-1">
          <button
            onClick={() => onChangeDay(addDays(day, -1))}
            aria-label="Previous day"
            className="rounded-md px-2 py-1 text-muted transition hover:bg-edge/5 hover:text-primary"
          >
            &lsaquo;
          </button>
          <h2 className="min-w-[11rem] text-center text-sm font-medium text-primary">{dayTitle(day)}</h2>
          <button
            onClick={() => onChangeDay(addDays(day, 1))}
            aria-label="Next day"
            className="rounded-md px-2 py-1 text-muted transition hover:bg-edge/5 hover:text-primary"
          >
            &rsaquo;
          </button>
          {!isToday && (
            <button
              onClick={() => onChangeDay(startOfDay(new Date()))}
              className="ml-1 rounded-md border border-edge/10 px-2.5 py-0.5 text-xs text-muted transition hover:border-edge/25 hover:text-primary"
            >
              Today
            </button>
          )}
        </div>
        <div className="flex items-baseline gap-3 font-mono text-xs text-muted">
          <span>
            planned <span className="text-primary/80">{formatHours(summary.totals.planned)}</span>
          </span>
          <span>
            focused <span className="text-success">{formatHours(summary.totals.seconds)}</span>
          </span>
          <span>
            <span className="text-primary/80">{summary.totals.sessions}</span> sessions
          </span>
        </div>
      </div>

      {summary.rows.length > 0 && (
        <div className="mb-3 flex flex-wrap gap-1.5 px-1">
          {summary.rows.map((r) => {
            const task = taskById.get(r.taskId)
            const color = colorFor(r.taskId)
            return (
              <button
                key={r.taskId}
                onClick={() => onFocusTask(r.taskId)}
                title={`Focus on ${task.name}`}
                className="flex items-center gap-2 rounded-lg border border-edge/[0.06] bg-surface px-2.5 py-1 text-xs transition hover:border-edge/[0.15]"
              >
                <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: rgba(color, 0.9) }} />
                <span className="max-w-[10rem] truncate text-primary/90">{task.name}</span>
                <span className="font-mono text-muted">
                  {r.sessions}× · <span className="text-success">{formatHours(r.seconds)}</span>
                  {r.planned > 0 && <span> / {formatHours(r.planned)}</span>}
                </span>
              </button>
            )
          })}
        </div>
      )}

      {currentBlock && (
        <div className="mb-3 flex items-center justify-between gap-3 rounded-xl border border-accent/30 bg-accent/[0.08] px-4 py-2.5">
          <p className="min-w-0 truncate text-sm text-primary/90">
            <span className="text-accent">Up now:</span> {taskById.get(currentBlock.block.taskId).name}
          </p>
          <button
            onClick={() => onFocusTask(currentBlock.block.taskId)}
            className="flex shrink-0 items-center gap-1.5 rounded-lg bg-accent px-3 py-1 text-sm font-medium text-white transition hover:brightness-110"
          >
            <PlayIcon /> Start
          </button>
        </div>
      )}

      <div
        ref={scrollRef}
        className="relative h-[70vh] overflow-y-auto rounded-2xl border border-edge/[0.06] bg-surface/60 lg:h-[calc(100vh-15rem)] lg:min-h-[28rem]"
      >
        {plan.status === 'error' && (
          <p className="sticky top-0 z-30 border-b border-edge/[0.06] bg-surface px-4 py-2 text-center text-xs text-muted">
            Couldn&rsquo;t load this day — are you offline?
          </p>
        )}

        <div
          ref={gridRef}
          className="relative select-none"
          style={{ height: DAY_MIN * PX_PER_MIN }}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          {/* hour grid + labels; also the click target for scheduling */}
          <div className="absolute inset-0 cursor-cell" onClick={handleBackgroundClick}>
            {Array.from({ length: 24 }, (_, h) => (
              <div
                key={h}
                className="absolute inset-x-0 border-t border-edge/[0.05]"
                style={{ top: h * HOUR_PX }}
              >
                <span className="absolute -top-2 left-0 w-[44px] bg-transparent text-right font-mono text-[10px] text-muted">
                  {h === 0 ? '' : labelForMinutes(h * 60)}
                </span>
                <div
                  className="absolute inset-x-0 border-t border-dashed border-edge/[0.025]"
                  style={{ top: HOUR_PX / 2, left: GUTTER_PX }}
                />
              </div>
            ))}
            {isToday && (
              <div
                aria-hidden
                className="pointer-events-none absolute inset-x-0 bg-edge/[0.015]"
                style={{ top: 0, height: nowMin * PX_PER_MIN, left: GUTTER_PX }}
              />
            )}
          </div>

          {/* lane of what actually happened (logged sessions) */}
          {sessionBars.map((s) => {
            const task = taskById.get(s.taskId)
            return (
              <div
                key={s.key}
                title={`${task ? task.name : 'Deleted task'} · ${labelForMinutes(s.start)}–${labelForMinutes(s.end)}${s.live ? ' · in progress' : ` · ${formatHours(s.seconds)}`}`}
                className={`absolute rounded-sm ${s.live ? 'animate-pulse' : ''}`}
                style={{
                  top: s.start * PX_PER_MIN,
                  height: Math.max(3, (s.end - s.start) * PX_PER_MIN),
                  left: GUTTER_PX + 2,
                  width: LANE_PX - 4,
                  background: s.live ? 'rgb(var(--c-success) / 0.9)' : 'rgb(var(--c-success) / 0.55)',
                }}
              />
            )
          })}

          {/* planned blocks */}
          <div
            className="pointer-events-none absolute inset-y-0 right-2"
            style={{ left: GUTTER_PX + LANE_PX + 4 }}
          >
            {laidOut.map(({ block, start, end, col, cols }) => {
              const task = taskById.get(block.taskId)
              const color = colorFor(block.taskId)
              const height = (end - start) * PX_PER_MIN
              const compact = height < 44
              const isActive = block.taskId === activeTaskId
              const isLiveNow = isToday && start <= nowMin && nowMin < end
              const isSelected = selectedId === block.id
              const isDragging = drag?.id === block.id
              const stats = overlapStats(
                plan.sessions,
                block.taskId,
                new Date(minutesToISO(day, start)).getTime(),
                new Date(minutesToISO(day, end)).getTime(),
              )
              const pct = 100 / cols
              return (
                <div
                  key={block.id}
                  onPointerDown={(e) => beginBlockDrag(e, block, 'move')}
                  className={`group pointer-events-auto absolute touch-none overflow-hidden rounded-lg border px-2 transition-shadow ${
                    isDragging ? 'z-20 cursor-grabbing shadow-lg shadow-black/40' : 'z-10 cursor-grab'
                  } ${isSelected ? 'ring-1 ring-edge/40' : ''}`}
                  style={{
                    top: start * PX_PER_MIN + 1,
                    height: height - 2,
                    left: `calc(${col * pct}% + 1px)`,
                    width: `calc(${pct}% - 3px)`,
                    background: rgba(color, isActive ? 0.3 : 0.16),
                    borderColor: rgba(color, isActive && isRunning ? 0.9 : isLiveNow ? 0.6 : 0.35),
                    boxShadow: isActive && isRunning ? `0 0 18px ${rgba(color, 0.25)}` : undefined,
                  }}
                >
                  <div
                    className="absolute inset-y-0 left-0 w-[3px]"
                    style={{ background: rgba(color, 0.9) }}
                  />
                  <div className={`flex h-full min-w-0 ${compact ? 'items-center gap-2' : 'flex-col py-1.5'}`}>
                    <div className="flex min-w-0 items-start justify-between gap-1">
                      <p className="truncate text-[13px] font-medium leading-tight text-primary">{task.name}</p>
                    </div>
                    <p className="shrink-0 truncate font-mono text-[11px] leading-tight text-primary/60">
                      {labelForMinutes(start)}–{labelForMinutes(end)}
                      {!compact && stats.count > 0 && (
                        <span className="text-success">
                          {' '}
                          · {stats.count}× {formatHours(stats.seconds)}
                        </span>
                      )}
                    </p>
                    {compact && stats.count > 0 && (
                      <span className="shrink-0 font-mono text-[11px] text-success">{stats.count}×</span>
                    )}
                  </div>

                  {/* actions: always on touch-selected, otherwise on hover */}
                  <div
                    className={`absolute right-1 top-1 flex items-center gap-1 transition-opacity ${
                      isSelected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                    }`}
                  >
                    {!(isActive && isRunning) && (
                      <button
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={() => onFocusTask(block.taskId)}
                        aria-label={`Start focus on ${task.name}`}
                        title="Start pomodoro"
                        className="flex h-6 w-6 items-center justify-center rounded-md bg-accent text-white shadow transition hover:brightness-110"
                      >
                        <PlayIcon />
                      </button>
                    )}
                    <button
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => handleDelete(block.id)}
                      aria-label={`Remove ${task.name} from the day`}
                      title="Remove from day"
                      className="flex h-6 w-6 items-center justify-center rounded-md bg-bg/80 text-sm text-muted transition hover:text-red-400"
                    >
                      &times;
                    </button>
                  </div>

                  {/* bottom edge: drag to change the length */}
                  <div
                    onPointerDown={(e) => beginBlockDrag(e, block, 'resize')}
                    className="absolute inset-x-0 bottom-0 h-2 cursor-ns-resize"
                  >
                    <div className="mx-auto mt-0.5 h-0.5 w-6 rounded-full bg-edge/0 transition group-hover:bg-edge/30" />
                  </div>
                </div>
              )
            })}

            {dropAt != null && (
              <div
                className="absolute inset-x-0 z-20 rounded-lg border border-dashed border-accent/70 bg-accent/10 px-2 py-1 font-mono text-[11px] text-accent"
                style={{ top: dropAt * PX_PER_MIN, height: DEFAULT_BLOCK_MIN * PX_PER_MIN }}
              >
                {labelForMinutes(dropAt)}–{labelForMinutes(dropAt + DEFAULT_BLOCK_MIN)}
              </div>
            )}

            {picker && (
              <div
                className="pointer-events-auto absolute left-0 z-30 w-72 max-w-full rounded-xl border border-edge/10 bg-surface p-2 shadow-xl shadow-black/50"
                style={{ top: Math.min(picker.min * PX_PER_MIN, DAY_MIN * PX_PER_MIN - 280) }}
                onClick={(e) => e.stopPropagation()}
              >
                <div className="mb-1.5 flex items-center justify-between px-1">
                  <p className="font-mono text-xs text-muted">
                    {labelForMinutes(picker.min)}–{labelForMinutes(picker.min + DEFAULT_BLOCK_MIN)}
                  </p>
                  <button
                    onClick={() => setPicker(null)}
                    aria-label="Close"
                    className="rounded px-1.5 text-muted hover:text-primary"
                  >
                    &times;
                  </button>
                </div>
                {tasks.length > 0 && (
                  <div className="mb-2 flex max-h-44 flex-col overflow-y-auto">
                    {tasks.map((t) => (
                      <button
                        key={t.id}
                        onClick={() => pickTask(t.id)}
                        className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-primary/90 transition hover:bg-edge/5"
                      >
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ background: rgba(colorFor(t.id), 0.9) }}
                        />
                        <span className="truncate">{t.name}</span>
                      </button>
                    ))}
                  </div>
                )}
                <form onSubmit={handlePickerCreate} className="flex gap-1.5">
                  <input
                    autoFocus
                    value={pickerName}
                    onChange={(e) => setPickerName(e.target.value)}
                    placeholder="New task…"
                    maxLength={200}
                    className="min-w-0 flex-1 rounded-md border border-edge/[0.08] bg-bg px-2 py-1 text-sm text-primary placeholder-muted outline-none focus:border-accent/60"
                  />
                  <button
                    type="submit"
                    className="rounded-md bg-accent px-2.5 py-1 text-sm font-medium text-white transition hover:brightness-110"
                  >
                    Add
                  </button>
                </form>
              </div>
            )}
          </div>

          {isToday && (
            <div
              aria-hidden
              className="pointer-events-none absolute right-0 z-20"
              style={{ top: nowMin * PX_PER_MIN, left: GUTTER_PX - 4 }}
            >
              <div className="absolute -top-[4px] left-0 h-2 w-2 rounded-full bg-red-400" />
              <div className="h-px bg-red-400/80" />
            </div>
          )}
        </div>
      </div>

      <p className="mt-2 px-1 text-xs text-muted/80">
        Drag a task from the list onto the day, or click an empty slot. Drag blocks to move, pull the bottom edge to resize, ▶ to start the pomodoro.
      </p>
    </section>
  )
}
