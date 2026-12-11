import { messages as ptBR } from './pt-BR.ts'
import { messages as zhCN } from './zh-CN.ts'

export type Locale = 'zh-CN' | 'pt-BR'

// zh-CN is the authoritative dictionary: its keys define MessageKey and act as
// the fallback for any key missing in the active locale.
export const DEFAULT_LOCALE: Locale = 'zh-CN'

export const LOCALES: Locale[] = ['zh-CN', 'pt-BR']

export const LOCALE_LABELS: Record<Locale, string> = {
  'zh-CN': '简体中文',
  'pt-BR': 'Português (BR)'
}

const dictionaries: Record<Locale, Record<string, string>> = {
  'zh-CN': zhCN,
  'pt-BR': ptBR
}

const STORAGE_KEY = 'sftp.locale'

// Validate a raw stored value; unknown or missing locales resolve to the default.
export function resolveLocale(raw: unknown): Locale {
  return typeof raw === 'string' && (LOCALES as string[]).includes(raw) ? (raw as Locale) : DEFAULT_LOCALE
}

function readStoredLocale(): Locale {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
    return resolveLocale(raw)
  } catch {
    // Storage may be unavailable (private mode, sandboxed frame) — fall back to default.
    return DEFAULT_LOCALE
  }
}

function persistLocale(locale: Locale): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, locale)
  } catch {
    // Non-fatal: language still applies for this session.
  }
}

let currentLocale: Locale = readStoredLocale()
const listeners = new Set<() => void>()

export function getLocale(): Locale {
  return currentLocale
}

export function setLocale(locale: Locale): void {
  if (!LOCALES.includes(locale) || locale === currentLocale) return
  currentLocale = locale
  persistLocale(locale)
  for (const notify of listeners) notify()
}

export function onLocaleChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export type MessageKey = keyof typeof zhCN
export type InterpolationParams = Record<string, string | number>

// Look up in the active locale, then fall back to zh-CN, then to the key itself.
export function t(key: MessageKey, params?: InterpolationParams): string {
  const template = dictionaries[currentLocale][key] ?? zhCN[key] ?? key
  if (!params) return template
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in params ? String(params[name]) : match
  )
}
