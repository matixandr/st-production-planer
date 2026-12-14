'use client'

import { memo, type CSSProperties, type ReactNode } from 'react'
import { useData } from '@/components/data-context'
import type { Dataset } from '@/lib/data/dataset'
import { tip } from './tooltip'

const BASE = process.env.NEXT_PUBLIC_BASE_PATH ?? ''

// Icons are shown at 32 CSS pixels, so the 32px atlas is exact on ordinary screens and a
// quarter of the memory. High-density screens get the 64px one. Decided once per page load.
const HIGH_DENSITY = typeof window !== 'undefined' && window.devicePixelRatio >= 1.5

function atlasFolder(data: Dataset): string {
  const sizes = data.atlas.sizes
  if (!sizes || sizes.length === 0) return ''
  const wanted = HIGH_DENSITY ? Math.max(...sizes) : Math.min(...sizes)
  return `${wanted}/`
}

function iconStyle(data: Dataset, thing: number, size: number): CSSProperties | null {
  const index = thing >= 0 ? data.icons[thing] : -1
  if (index === undefined || index < 0) return null
  const { cols } = data.atlas
  const perSheet = cols * cols
  const sheet = Math.floor(index / perSheet)
  const cell = index % perSheet
  return {
    width: size,
    height: size,
    backgroundImage: `url(${BASE}/data/icons/${atlasFolder(data)}${sheet}.webp)`,
    backgroundSize: `${cols * size}px auto`,
    backgroundPosition: `-${(cell % cols) * size}px -${Math.floor(cell / cols) * size}px`,
  }
}

/** The in-game icon of an item or fluid. Memoized: it only depends on the three values it is given. */
export const ItemIcon = memo(function ItemIcon({ thing, size = 32, className = '' }: { thing: number; size?: number; className?: string }) {
  const data = useData()
  const style = iconStyle(data, thing, size)
  if (!style) {
    // Not in any creative tab, so the game exported no icon for it.
    return (
      <span
        aria-hidden
        className={`flex items-center justify-center bg-[#2a2932] text-ink-soft ${className}`}
        style={{ width: size, height: size, fontSize: size >= 32 ? 18 : 9, lineHeight: 1 }}
      >
        ?
      </span>
    )
  }
  return <span aria-hidden className={`mc-icon ${className}`} style={style} />
})

/** Standard tooltip body for an item or fluid: name, optional extra lines, then where it comes from. */
export function ThingTip({ thing, children, accepts }: { thing: number; children?: ReactNode; accepts?: string | null }) {
  const data = useData()
  return (
    <div className="flex flex-col gap-[2px]">
      <span>{data.names[thing]}</span>
      {children}
      {accepts ? <span className="text-mc-gray">Accepts any {accepts}</span> : null}
      <span className="text-[#8080ff] italic">{data.modName(thing)}</span>
      <span className="text-mc-dark-gray">{data.ids[thing]}</span>
    </div>
  )
}

interface SlotProps {
  thing: number
  /** Text in the bottom right corner, like a stack count. */
  count?: string
  /** Small yellow text in the top left corner (chance, "NC" for not consumed). */
  corner?: string
  /** Green plus in the top right corner: this slot can be expanded into its own recipe. */
  plus?: boolean
  /** Builds the tooltip when the slot is hovered. Defaults to the item's name and origin. */
  tooltip?: () => ReactNode
  onClick?: () => void
  /** Like onClick, but called with this slot's `thing`, so one function can serve a whole grid. */
  onPick?: (thing: number) => void
  label?: string
  selected?: boolean
  className?: string
}

/**
 * An inventory slot. Becomes a button when it has an onClick or onPick.
 *
 * Memoized, because a graph or a picker shows hundreds of them: a slot re-renders only when
 * one of its props changes. For that to work the functions passed in must keep their identity
 * between renders (useCallback, or `onPick` with one shared function). A `tooltip` or `onClick`
 * written inline as an arrow function is a new prop every time and defeats it.
 */
export const Slot = memo(function Slot({ thing, count, corner, plus, tooltip, onClick, onPick, label, selected, className = '' }: SlotProps) {
  const data = useData()
  const handleClick = onPick ? () => onPick(thing) : onClick
  const tipProps = tip(tooltip ?? (() => <ThingTip thing={thing} />))
  const small = (count?.length ?? 0) > 3
  const content = (
    <>
      <ItemIcon thing={thing} className="absolute top-[2px] left-[2px]" />
      {corner ? <span className="absolute top-0 left-[2px] text-[9px] leading-[10px] text-mc-yellow [text-shadow:1px_1px_0_#3f3f00]">{corner}</span> : null}
      {plus ? <span className="absolute top-0 right-[2px] text-[9px] leading-[10px] text-mc-green [text-shadow:1px_1px_0_#003f00]">+</span> : null}
      {count ? (
        <span className="mc-slot-count" style={small ? { fontSize: 9, lineHeight: '10px', textShadow: '1px 1px 0 #3f3f3f', bottom: 2 } : undefined}>
          {count}
        </span>
      ) : null}
      {selected ? <span className="pointer-events-none absolute inset-0 border-2 border-mc-yellow" /> : null}
    </>
  )
  if (handleClick) {
    return (
      <button type="button" className={`mc-slot ${className}`} data-interactive="true" aria-label={label ?? data.names[thing]} onClick={handleClick} {...tipProps}>
        {content}
      </button>
    )
  }
  return (
    <span className={`mc-slot ${className}`} {...tipProps}>
      {content}
    </span>
  )
})
