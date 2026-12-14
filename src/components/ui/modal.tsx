'use client'

import { AnimatePresence, motion } from 'motion/react'
import { useEffect, type ReactNode } from 'react'
import { hideTooltip } from './tooltip'

interface ModalProps {
  open: boolean
  title: string
  onClose: () => void
  children: ReactNode
  /** Tailwind width class for the window. */
  width?: string
}

/** A Minecraft window over a dimmed world, like opening a chest. */
export function Modal({ open, title, onClose, children, width = 'w-[760px]' }: ModalProps) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      hideTooltip()
    }
  }, [open, onClose])

  return (
    <AnimatePresence>
      {open ? (
        <motion.div
          className="fixed inset-0 z-[500] flex items-center justify-center bg-[rgba(16,16,16,0.75)] p-4"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.12 }}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) onClose()
          }}
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label={title}
            className={`mc-panel flex max-h-full max-w-full flex-col gap-3 p-4 ${width}`}
            initial={{ scale: 0.96, y: 8 }}
            animate={{ scale: 1, y: 0 }}
            exit={{ scale: 0.96, y: 8 }}
            transition={{ duration: 0.12, ease: 'easeOut' }}
          >
            <div className="flex items-center justify-between gap-4">
              <h2 className="truncate">{title}</h2>
              <button type="button" className="mc-btn mc-btn-sm" onClick={onClose}>
                Close
              </button>
            </div>
            {children}
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}
