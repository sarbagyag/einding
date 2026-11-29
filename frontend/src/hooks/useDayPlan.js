import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../api'

// Local midnight of the given date.
export function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

export function addDays(date, n) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + n)
}

// Loads the planned blocks and the actually-logged sessions for one local day.
// Block edits are applied optimistically and rolled back if the server says no.
export function useDayPlan(day) {
  const [blocks, setBlocks] = useState([])
  const [sessions, setSessions] = useState([])
  const [status, setStatus] = useState('loading') // loading | ready | error
  const dayMs = day.getTime()
  const rangeRef = useRef(null)

  const range = useCallback(() => {
    const from = new Date(dayMs)
    return { from: from.toISOString(), to: addDays(from, 1).toISOString() }
  }, [dayMs])

  useEffect(() => {
    let cancelled = false
    const { from, to } = range()
    rangeRef.current = from
    setStatus('loading')
    setBlocks([])
    setSessions([])
    Promise.all([api.listBlocks(from, to), api.listSessionsInRange(from, to)])
      .then(([b, s]) => {
        if (cancelled) return
        setBlocks(b)
        setSessions(s)
        setStatus('ready')
      })
      .catch(() => {
        if (!cancelled) setStatus('error')
      })
    return () => {
      cancelled = true
    }
  }, [range])

  const reloadSessions = useCallback(async () => {
    const { from, to } = range()
    const fresh = await api.listSessionsInRange(from, to)
    // Ignore the response if the user flipped to another day meanwhile.
    if (rangeRef.current === from) setSessions(fresh)
  }, [range])

  const createBlock = useCallback(async (taskId, startAt, endAt) => {
    const created = await api.createBlock({ taskId, startAt, endAt })
    setBlocks((prev) => [...prev, created])
    return created
  }, [])

  const updateBlock = useCallback(
    async (id, startAt, endAt) => {
      const before = blocks.find((b) => b.id === id)
      setBlocks((prev) => prev.map((b) => (b.id === id ? { ...b, startAt, endAt } : b)))
      try {
        const updated = await api.updateBlock(id, { startAt, endAt })
        setBlocks((prev) => prev.map((b) => (b.id === id ? updated : b)))
      } catch (err) {
        if (before) setBlocks((prev) => prev.map((b) => (b.id === id ? before : b)))
        throw err
      }
    },
    [blocks],
  )

  const deleteBlock = useCallback(
    async (id) => {
      const before = blocks
      setBlocks((prev) => prev.filter((b) => b.id !== id))
      try {
        await api.deleteBlock(id)
      } catch (err) {
        setBlocks(before)
        throw err
      }
    },
    [blocks],
  )

  // Drops blocks whose task was deleted (the server cascades; this keeps the
  // UI in step without a refetch).
  const forgetTask = useCallback((taskId) => {
    setBlocks((prev) => prev.filter((b) => b.taskId !== taskId))
  }, [])

  return { blocks, sessions, status, reloadSessions, createBlock, updateBlock, deleteBlock, forgetTask }
}
