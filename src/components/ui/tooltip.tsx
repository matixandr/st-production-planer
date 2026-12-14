'use client'

import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { create } from 'zustand'

// One Minecraft-style tooltip for the whole app. It follows the cursor, like in the game.

interface TooltipState {
  content: ReactNode | null
  x: number
  y: number
  /** Element the tooltip belongs to. */
  anchor: Element | null
  show: (content: ReactNode, x: number, y: number, anchor: Element) => void
  hide: () => void
}

const useTooltip = create<TooltipState>((set) => ({
  content: null,
  x: 0,
  y: 0,
  anchor: null,
  show: (content, x, y, anchor) => set({ content, x, y, anchor }),
  hide: () => set({ content: null, anchor: null }),
}))

/** Props to spread on any element that should show a tooltip while hovered or focused. */
export function tip(render: () => ReactNode) {
  return {
    onMouseEnter: (e: React.MouseEvent) => useTooltip.getState().show(render(), e.clientX, e.clientY, e.currentTarget),
    onMouseLeave: () => useTooltip.getState().hide(),
    onFocus: (e: React.FocusEvent) => {
      const box = (e.currentTarget as HTMLElement).getBoundingClientRect()
      useTooltip.getState().show(render(), box.right, box.top, e.currentTarget)
    },
    onBlur: () => useTooltip.getState().hide(),
  }
}

export const hideTooltip = () => useTooltip.getState().hide()

export function TooltipLayer() {
  const content = useTooltip((s) => s.content)
  const startX = useTooltip((s) => s.x)
  const startY = useTooltip((s) => s.y)
  const anchor = useTooltip((s) => s.anchor)
  const hide = useTooltip((s) => s.hide)
  const ref = useRef<HTMLDivElement>(null)

  // A list that re-renders under a still cursor never fires mouseleave, so check that the
  // hovered element still exists.
  useEffect(() => {
    if (!anchor) return
    const id = window.setInterval(() => {
      if (!anchor.isConnected) hide()
    }, 150)
    return () => window.clearInterval(id)
  }, [anchor, hide])

  useEffect(() => {
    const el = ref.current
    if (content === null || !el) return
    let x = startX
    let y = startY
    let width = 0
    let height = 0
    const place = () => {
      // Sit to the lower right of the cursor; flip when it would leave the window.
      let left = x + 18
      let top = y - 6
      if (left + width + 6 > window.innerWidth) left = Math.max(6, x - width - 14)
      if (top + height + 6 > window.innerHeight) top = Math.max(6, window.innerHeight - height - 6)
      if (top < 6) top = 6
      el.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`
      el.style.visibility = 'visible'
    }
    // The size comes from a ResizeObserver, which reports after the browser has laid the tooltip
    // out anyway. Reading offsetWidth here instead forced an extra layout of the page for every
    // tooltip shown, which was close to half the layout cost of scrolling a grid under the cursor.
    // The tooltip stays hidden until the first report, one frame later.
    const observer = new ResizeObserver(([entry]) => {
      const box = entry.borderBoxSize[0]
      width = box.inlineSize
      height = box.blockSize
      place()
    })
    observer.observe(el)
    const onMove = (e: MouseEvent) => {
      x = e.clientX
      y = e.clientY
      if (width > 0) place()
    }
    window.addEventListener('mousemove', onMove)
    return () => {
      observer.disconnect()
      window.removeEventListener('mousemove', onMove)
    }
  }, [content, startX, startY])

  if (content === null || typeof document === 'undefined') return null
  return createPortal(
    <div ref={ref} role="tooltip" className="mc-tooltip pointer-events-none fixed top-0 left-0 z-[1000]" style={{ visibility: 'hidden' }}>
      {content}
    </div>,
    document.body,
  )
}
