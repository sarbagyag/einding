import { useCallback, useEffect, useRef, useState } from 'react'
import ActiveTask from './components/ActiveTask'
import TaskList from './components/TaskList'
import Quote from './components/Quote'
import SideTriggers from './components/SideTriggers'
import SidePanel from './components/SidePanel'
import VocabReview from './components/VocabReview'
import NewsPanel from './components/NewsPanel'
import DayTimeline from './components/DayTimeline'
import { useTasks } from './hooks/useTasks'
import { useTimer } from './hooks/useTimer'
import { useDayPlan, startOfDay } from './hooks/useDayPlan'
import { useTheme } from './hooks/useTheme'
import { playBeep, playAlarm, unlockAudio } from './beep'
import { notify, requestNotificationPermission } from './notify'
import { formatClock, formatHours } from './format'

function SunIcon() {
  return (
    <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
      <circle cx="8" cy="8" r="3" />
      <path d="M8 1v1.5M8 13.5V15M1 8h1.5M13.5 8H15M3 3l1 1M12 12l1 1M3 13l1-1M12 4l1-1" />
    </svg>
  )
}

function MoonIcon() {
  return (
    <svg viewBox="0 0 16 16" className="h-4 w-4" fill="currentColor">
      <path d="M6.2 1.3a.6.6 0 0 1 .1.7 5.6 5.6 0 0 0 7.7 7.7.6.6 0 0 1 .8.8A7 7 0 1 1 5.5 1.2a.6.6 0 0 1 .7.1Z" />
    </svg>
  )
}

export default function App() {
  const { theme, toggleTheme } = useTheme()
  const { tasks, isOffline, createTask, renameTask, moveTask, deleteTask, logSession } = useTasks()
  const [notice, setNotice] = useState(null)
  const noticeTimeoutRef = useRef(null)
  // Which distraction panel is open — hidden by default, shown on click,
  // auto-hidden again by SidePanel after a stretch of inactivity.
  const [openPanel, setOpenPanel] = useState(null)
  const [day, setDay] = useState(() => startOfDay(new Date()))
  const plan = useDayPlan(day)
  const { reloadSessions } = plan

  const showNotice = useCallback((message) => {
    setNotice(message)
    clearTimeout(noticeTimeoutRef.current)
    noticeTimeoutRef.current = setTimeout(() => setNotice(null), 4000)
  }, [])

  const handleWorkSessionComplete = useCallback(
    (taskId, session) => {
      logSession(taskId, session)
        .then(() => reloadSessions())
        .catch(() => showNotice("Couldn't sync the session — check your connection."))
    },
    [logSession, reloadSessions, showNotice],
  )

  const timer = useTimer({
    onWorkSessionComplete: handleWorkSessionComplete,
    onPhaseComplete: (phase) => {
      if (phase === 'countdown') {
        playAlarm()
        notify("Time's up", 'Your timer has finished.')
      } else if (phase === 'work') {
        playBeep()
        notify('Focus session done', 'Time for a break.')
      } else {
        playBeep()
        notify('Break over', 'Back to it.')
      }
    },
  })

  const activeTask = tasks.find((t) => t.id === timer.activeTaskId) || null
  const totalInvested = tasks.reduce((sum, t) => sum + t.totalSeconds, 0)

  // The in-progress work stretch, drawn live on the timeline's "done" lane.
  const isWorkPhase = timer.timerState.mode !== 'pomodoro' || timer.timerState.phase === 'work'
  const liveSession =
    activeTask && timer.timerState.isRunning && isWorkPhase && timer.accruedSeconds > 0
      ? {
          taskId: activeTask.id,
          startAt: new Date(Date.now() - timer.accruedSeconds * 1000).toISOString(),
          endAt: new Date().toISOString(),
        }
      : null

  // Keep the countdown visible in the tab title while the timer runs, so a
  // backgrounded tab still tells you where you stand at a glance.
  useEffect(() => {
    if (timer.timerState.isRunning && activeTask) {
      const prefix = timer.timerState.phase === 'break' ? 'Break' : activeTask.name
      document.title = `${formatClock(timer.value)} · ${prefix}`
    } else {
      document.title = 'Einding'
    }
  })

  const handleDoNow = (taskId) => {
    timer.switchActiveTask(taskId)
  }

  // Start the pomodoro on a task from the timeline: switch to it if needed
  // (closing out the old task's time), then run.
  const handleFocusTask = (taskId) => {
    unlockAudio()
    requestNotificationPermission()
    if (timer.activeTaskId !== taskId) {
      timer.switchActiveTask(taskId)
      timer.start()
    } else if (!timer.timerState.isRunning) {
      timer.start()
    }
  }

  const handleCreateForTimeline = async (name) => {
    try {
      return await createTask(name)
    } catch {
      showNotice("Couldn't add the task — check your connection.")
      return null
    }
  }

  const handleDelete = async (taskId) => {
    if (taskId === timer.activeTaskId) {
      timer.clearActiveTask()
    }
    try {
      await deleteTask(taskId)
      plan.forgetTask(taskId)
    } catch {
      showNotice("Couldn't delete the task — check your connection.")
    }
  }

  const handleCreate = async (name) => {
    try {
      await createTask(name)
    } catch {
      showNotice("Couldn't add the task — check your connection.")
    }
  }

  const handleRename = async (taskId, name) => {
    try {
      await renameTask(taskId, name)
    } catch {
      showNotice("Couldn't rename the task — check your connection.")
    }
  }

  const handleMove = (taskId, direction) => {
    moveTask(taskId, direction).catch(() =>
      showNotice("Couldn't save the new order — check your connection."),
    )
  }

  return (
    <div className="mx-auto min-h-full max-w-[1400px] px-4 py-8 sm:py-12 lg:px-10">
      <header className="mb-8 flex items-center justify-between border-b border-edge/[0.06] px-1 pb-6 lg:mb-10 lg:pb-8">
        <h1 className="text-xl font-semibold tracking-tight text-primary">
          Einding<span className="text-accent">.</span>
        </h1>
        <div className="flex items-center gap-3">
          {totalInvested > 0 && (
            <span className="font-mono text-sm text-muted">{formatHours(totalInvested)} total</span>
          )}
          {isOffline && (
            <span className="rounded-full border border-edge/[0.08] bg-surface px-3 py-1 text-xs text-muted">
              Offline
            </span>
          )}
          <button
            onClick={toggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            title={theme === 'dark' ? 'Light mode' : 'Dark mode'}
            className="rounded-lg border border-edge/[0.08] p-2 text-muted transition hover:border-edge/20 hover:text-primary"
          >
            {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
          </button>
        </div>
      </header>

      {notice && (
        <div className="mb-4 rounded-xl border border-red-400/30 bg-red-500/10 px-4 py-2.5 text-sm text-red-300">
          {notice}
        </div>
      )}

      <div className="lg:grid lg:grid-cols-[400px_1fr] lg:items-start lg:gap-8">
        <div className="flex flex-col gap-8">
          <ActiveTask task={activeTask} timer={timer} />

          <TaskList
            tasks={tasks}
            activeTaskId={timer.activeTaskId}
            onDoNow={handleDoNow}
            onDelete={handleDelete}
            onCreate={handleCreate}
            onRename={handleRename}
            onMove={handleMove}
          />
        </div>

        <DayTimeline
          day={day}
          onChangeDay={setDay}
          tasks={tasks}
          plan={plan}
          activeTaskId={timer.activeTaskId}
          isRunning={timer.timerState.isRunning}
          liveSession={liveSession}
          onFocusTask={handleFocusTask}
          onCreateTask={handleCreateForTimeline}
          onError={showNotice}
        />
      </div>

      <Quote />

      <SideTriggers onOpen={setOpenPanel} />

      {openPanel === 'vocab' && (
        <SidePanel title="German Vocab" onClose={() => setOpenPanel(null)}>
          <VocabReview />
        </SidePanel>
      )}
      {openPanel === 'news' && (
        <SidePanel title="News Digest" onClose={() => setOpenPanel(null)} wide>
          <NewsPanel />
        </SidePanel>
      )}
    </div>
  )
}
