import { assert, test } from 'orca/testing'
import {
  DEFAULT_LOCALE,
  getLocale,
  onLocaleChange,
  resolveLocale,
  setLocale,
  t,
  type Locale
} from '../src/panel/i18n/index.ts'
import { messages as ptBR } from '../src/panel/i18n/pt-BR.ts'
import { messages as zhCN } from '../src/panel/i18n/zh-CN.ts'

test('default locale is zh-CN', () => {
  assert.equal(DEFAULT_LOCALE, 'zh-CN')
})

test('resolveLocale falls back to zh-CN for unknown or missing values', () => {
  assert.equal(resolveLocale(undefined), 'zh-CN')
  assert.equal(resolveLocale(null), 'zh-CN')
  assert.equal(resolveLocale(''), 'zh-CN')
  assert.equal(resolveLocale('en-US'), 'zh-CN')
  assert.equal(resolveLocale('pt-BR'), 'pt-BR')
  assert.equal(resolveLocale('zh-CN'), 'zh-CN')
})

test('both locales define exactly the same key set', () => {
  const zhKeys = Object.keys(zhCN).sort()
  const ptKeys = Object.keys(ptBR).sort()
  assert.equal(JSON.stringify(ptKeys), JSON.stringify(zhKeys))
  assert.ok(zhKeys.length > 100)
})

test('t() returns zh-CN text and interpolates {params}', () => {
  setLocale('zh-CN')
  assert.equal(t('pane.downloadToLocal'), '下载到本地')
  assert.equal(t('ctx.openFolder'), '打开文件夹')
  assert.equal(t('pane.itemsCount', { count: 3 }), '3 个项目')
  assert.equal(t('notify.connectedTo', { host: 'srv1' }), '已连接到 srv1')
  assert.equal(t('pane.remoteWith', { title: 'web' }), '远程 · web')
})

test('t() serves pt-BR strings when that locale is active', () => {
  setLocale('pt-BR')
  assert.equal(t('ctx.openFolder'), 'Abrir pasta')
  assert.equal(t('pane.sendTo', { target: 'Prod' }), 'Enviar para Prod')
  setLocale('zh-CN')
})

test('t() falls back to the raw key when the key is missing everywhere', () => {
  setLocale('zh-CN')
  const missing = 'ctx.__missing_for_test__' as keyof typeof zhCN
  assert.equal(t(missing), 'ctx.__missing_for_test__')
})

test('setLocale ignores unknown locales and notifies subscribers on change', () => {
  setLocale('zh-CN')
  let notified = 0
  const unsubscribe = onLocaleChange(() => notified++)
  setLocale('xx-YY' as Locale)
  assert.equal(getLocale(), 'zh-CN')
  assert.equal(notified, 0)
  setLocale('pt-BR')
  assert.equal(getLocale(), 'pt-BR')
  assert.equal(notified, 1)
  unsubscribe()
  setLocale('zh-CN')
})
