import { createElement, useEffect, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type { ViewerLabels } from '../labels.js'
import type { FontFallbackMode } from '../pdfEdit.js'
import { FullWindow, type SavePdf } from '../react/FileViewer.js'

export interface OpenFileViewerOptions {
  url?: string
  data?: Uint8Array | Blob
  file: string
  name: string
  labels?: Partial<ViewerLabels>
  editHint?: string
  fontFallback?: FontFallbackMode
  className?: string
  /**
   * Saves edited PDF bytes.
   * Return `{ error }` on failure, or `{ url?, data? }` on success (omitting both cache-busts HTTP URLs).
   */
  onSave?: (bytes: Uint8Array) => Promise<{ error?: string | null; url?: string; data?: Uint8Array | Blob } | null | void>
  onClose?: () => void
}

function bustUrl(url: string): string {
  if (url.startsWith('blob:')) return url
  const parsed = new URL(url, window.location.origin)
  parsed.searchParams.set('v', String(Date.now()))
  return parsed.pathname + parsed.search + parsed.hash
}

let hostRoot: Root | null = null
let setCurrentRequest: ((req: OpenFileViewerOptions | null) => void) | null = null

function FileViewerHost({ initial }: { initial: OpenFileViewerOptions }) {
  const [req, setReq] = useState<OpenFileViewerOptions | null>(initial)
  const reqRef = useRef(req)
  reqRef.current = req

  useEffect(() => {
    setCurrentRequest = setReq
    return () => {
      if (setCurrentRequest === setReq) setCurrentRequest = null
    }
  }, [])

  const isOpen = req !== null
  useEffect(() => {
    if (!isOpen) return
    history.pushState({ pdfBrowserFullWindow: true }, '')
    const back = () => {
      const closing = reqRef.current
      setReq(null)
      closing?.onClose?.()
    }
    window.addEventListener('popstate', back)
    return () => window.removeEventListener('popstate', back)
  }, [isOpen])

  if (!req) return null

  const onSave = req.onSave
  const save: SavePdf | undefined = onSave
    ? async (bytes) => {
        const res = await onSave(bytes)
        if (res && typeof res === 'object' && res.error) return res.error
        if (res && typeof res === 'object' && res.data) {
          setReq((prev) => (prev ? { ...prev, data: res.data, url: res.url ?? prev.url } : null))
        } else {
          const nextUrl = res && typeof res === 'object' && res.url ? res.url : req.url ? bustUrl(req.url) : undefined
          setReq((prev) => (prev ? { ...prev, ...(nextUrl ? { url: nextUrl } : { data: bytes }) } : null))
        }
        return null
      }
    : undefined

  return createElement(FullWindow, {
    ...(req.url ? { url: req.url } : {}),
    ...(req.data ? { data: req.data } : {}),
    file: req.file,
    name: req.name,
    ...(save ? { onSave: save } : {}),
    ...(req.labels ? { labels: req.labels } : {}),
    ...(req.editHint ? { editHint: req.editHint } : {}),
    ...(req.fontFallback ? { fontFallback: req.fontFallback } : {}),
    ...(req.className ? { className: req.className } : {}),
  })
}

/**
 * Imperatively opens a full-window PDF/image viewer & in-place editor.
 * Useful in vanilla JS or non-React applications.
 */
export function openFileViewer(options: OpenFileViewerOptions): void {
  if (!hostRoot) {
    let container = document.getElementById('pdf-browser-root')
    if (!container) {
      container = document.createElement('div')
      container.id = 'pdf-browser-root'
      document.body.appendChild(container)
    }
    hostRoot = createRoot(container)
    hostRoot.render(createElement(FileViewerHost, { initial: options }))
    return
  }
  setCurrentRequest?.(options)
}
