/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      fontFamily: {
        mono: ['"JetBrains Mono"', 'monospace'],
        sans: ['Inter', 'sans-serif'],
      },
      colors: {
        // Channels live in CSS variables (src/index.css) so light/dark is a
        // single attribute flip on <html>, and /opacity modifiers still work.
        bg: 'rgb(var(--c-bg) / <alpha-value>)',
        surface: 'rgb(var(--c-surface) / <alpha-value>)',
        accent: 'rgb(var(--c-accent) / <alpha-value>)',
        primary: 'rgb(var(--c-primary) / <alpha-value>)',
        muted: 'rgb(var(--c-muted) / <alpha-value>)',
        success: 'rgb(var(--c-success) / <alpha-value>)',
        // Hairlines and hover washes: white on dark, black on light.
        edge: 'rgb(var(--c-edge) / <alpha-value>)',
      },
    },
  },
  plugins: [],
}
