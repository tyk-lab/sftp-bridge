export interface MenuPositionInput {
  x: number
  y: number
  menuWidth: number
  menuHeight: number
  viewportWidth: number
  viewportHeight: number
  margin?: number
}

export interface MenuPosition {
  left: number
  top: number
  maxHeight: number
}

export const MENU_VIEWPORT_MARGIN = 8

export function computeMenuPosition(input: MenuPositionInput): MenuPosition {
  const margin = input.margin ?? MENU_VIEWPORT_MARGIN
  const { x, y, menuWidth, viewportWidth, viewportHeight } = input
  const maxHeight = Math.max(0, viewportHeight - margin * 2)
  const menuHeight = Math.min(input.menuHeight, maxHeight)

  const left = Math.max(margin, Math.min(x, viewportWidth - margin - menuWidth))

  let top = y
  if (y + menuHeight > viewportHeight - margin) {
    top = y - menuHeight >= margin ? y - menuHeight : viewportHeight - margin - menuHeight
  }
  top = Math.max(margin, top)

  return { left, top, maxHeight }
}
