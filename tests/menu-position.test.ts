import { assert, test } from 'orca/testing'
import { computeMenuPosition } from '../src/shared/menu-position.ts'

const viewport = { viewportWidth: 800, viewportHeight: 600 }

test('computeMenuPosition opens at the pointer when the menu fits', () => {
  const pos = computeMenuPosition({ x: 100, y: 120, menuWidth: 220, menuHeight: 300, ...viewport })
  assert.equal(pos.left, 100)
  assert.equal(pos.top, 120)
  assert.equal(pos.maxHeight, 584)
})

test('computeMenuPosition flips upward when there is no room below', () => {
  const pos = computeMenuPosition({ x: 100, y: 560, menuWidth: 220, menuHeight: 400, ...viewport })
  assert.equal(pos.top, 160)
  assert.ok(pos.top + 400 <= 600 - 8)
})

test('computeMenuPosition clamps to the bottom edge when neither side fits', () => {
  const pos = computeMenuPosition({ x: 100, y: 300, menuWidth: 220, menuHeight: 400, ...viewport })
  assert.equal(pos.top, 192)
  assert.ok(pos.top >= 8)
  assert.ok(pos.top + 400 <= 600 - 8)
})

test('computeMenuPosition clamps horizontally at the right and left edges', () => {
  const right = computeMenuPosition({ x: 790, y: 50, menuWidth: 220, menuHeight: 100, ...viewport })
  assert.equal(right.left, 572)
  const narrow = computeMenuPosition({ x: 50, y: 50, menuWidth: 220, menuHeight: 100, viewportWidth: 200, viewportHeight: 600 })
  assert.equal(narrow.left, 8)
})

test('computeMenuPosition limits height and keeps margins in a very short viewport', () => {
  const pos = computeMenuPosition({ x: 20, y: 150, menuWidth: 220, menuHeight: 480, viewportWidth: 800, viewportHeight: 200 })
  assert.equal(pos.maxHeight, 184)
  assert.equal(pos.top, 8)
})
