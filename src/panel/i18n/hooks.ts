import { useEffect, useState } from 'preact/hooks'
import { getLocale, onLocaleChange, type Locale } from './index.ts'

// Subscribe the calling component to locale changes; switching the language
// re-renders the whole panel tree (child components are not memoized).
// Kept apart from index.ts so non-UI code (tests) can import the pure core
// without pulling preact into its module graph.
export function useLocale(): Locale {
  const [locale, setLocaleState] = useState(getLocale())
  useEffect(() => {
    const unsubscribe = onLocaleChange(() => setLocaleState(getLocale()))
    return unsubscribe
  }, [])
  return locale
}
