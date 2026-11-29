import { useCallback, useEffect, useState } from 'react'

const THEME_KEY = 'einding:theme'
const META_COLORS = { dark: '#0f0f0f', light: '#f6f5f1' }

function storedTheme() {
  try {
    const t = localStorage.getItem(THEME_KEY)
    return t === 'light' || t === 'dark' ? t : null
  } catch {
    return null
  }
}

function systemTheme() {
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
}

// Light/dark: follows the OS until the user picks one, then remembers it.
// index.html applies the same choice before first paint to avoid a flash.
export function useTheme() {
  const [theme, setTheme] = useState(() => storedTheme() || systemTheme())

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', META_COLORS[theme])
  }, [theme])

  // While there's no explicit choice, track OS changes live.
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: light)')
    const onChange = () => {
      if (!storedTheme()) setTheme(mq.matches ? 'light' : 'dark')
    }
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  const toggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next = prev === 'dark' ? 'light' : 'dark'
      try {
        localStorage.setItem(THEME_KEY, next)
      } catch {
        // private mode etc. — the toggle still works for this visit
      }
      return next
    })
  }, [])

  return { theme, toggleTheme }
}
