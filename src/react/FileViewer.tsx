import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import { enLabels, type ViewerLabels } from '../labels.js'
import type { PDFDocumentProxy, PDFPageProxy } from '../pdf.js'
import type { EditableItem, FontFallbackMode } from '../pdfEdit.js'
import {
  CheckIcon,
  ExternalLinkIcon,
  FileTextIcon,
  Maximize2Icon,
  PencilIcon,
  RotateCcwIcon,
  XIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from './icons.js'

const ZOOMS = [1, 1.5, 2, 3]
const IMAGES = new Set(['png', 'jpg', 'jpeg', 'webp'])

export type SavePdf = (bytes: Uint8Array) => Promise<string | null>

export interface CommonViewerProps {
  /** URL of the PDF or image to display (can be an HTTP URL or a `blob:` URL). */
  url?: string
  /** Optional raw binary content to display directly without fetching a URL. */
  data?: Uint8Array | Blob
  /** Filename (used to determine file type such as `.pdf`, `.png`, `.jpg`, `.webp`). */
  file: string
  /** Display title shown in the viewer header. */
  name: string
  /** When provided for a PDF, enables in-place text/form editing and calls this callback on save. */
  onSave?: SavePdf
  /** Font fallback strategy when editing subsetted fonts (default: `'auto'`). */
  fontFallback?: FontFallbackMode
  /** Custom UI labels (merged with `enLabels`; `esLabels` is also exported). */
  labels?: Partial<ViewerLabels>
  /** Convenience override for the edit-mode hint banner. */
  editHint?: string
  /** Optional extra CSS class on the viewer container/dialog. */
  className?: string
}

function mergeLabels(custom?: Partial<ViewerLabels>, editHint?: string): ViewerLabels {
  if (!custom && !editHint) return enLabels
  return { ...enLabels, ...custom, ...(editHint ? { editHint } : {}) }
}

/** One attached file. A press shows it over the whole window. `file` is the name on disk, `name` what the owner knows it by. */
export function FileButton(props: CommonViewerProps) {
  const [full, openFull] = useFullWindow()
  return (
    <>
      <FileRow name={props.name} onClick={openFull} />
      {full && <FullWindow {...props} />}
    </>
  )
}

/** `shown` says whether the file is the one in the preview next to the list. */
export function FileRow({ name, shown, note, className, onClick }: { name: string; shown?: boolean; note?: string; className?: string; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={shown} className={`fv-row${className ? ` ${className}` : ''}`} onClick={onClick}>
      <FileTextIcon className="fv-icon-sm" />
      <span className="fv-row-name">{name}</span>
      {note && <span className="fv-row-note">{note}</span>}
    </button>
  )
}

/** The file as a part of the page, to read it while filling in a form. */
export function FilePreview(props: CommonViewerProps & { onClose: () => void }) {
  const { onClose, className, ...rest } = props
  const [full, openFull] = useFullWindow()
  const t = useMemo(() => mergeLabels(rest.labels, rest.editHint), [rest.labels, rest.editHint])
  return (
    <section aria-label={t.previewAria(rest.name)} className={`fv-preview fv-root${className ? ` ${className}` : ''}`}>
      <FileView {...rest}>
        <button type="button" aria-label={t.fullScreen} className="fv-btn fv-btn-icon" onClick={openFull}>
          <Maximize2Icon className="fv-icon" />
        </button>
        <button type="button" aria-label={t.hidePreview} className="fv-btn fv-btn-icon" onClick={onClose}>
          <XIcon className="fv-icon" />
        </button>
      </FileView>
      {full && <FullWindow {...rest} {...(className ? { className } : {})} />}
    </section>
  )
}

/** The full window is a step in the browser's history, so Back closes it and stays on the page. */
export function useFullWindow(): [boolean, () => void] {
  const [full, setFull] = useState(false)
  useEffect(() => {
    if (!full) return
    const back = () => setFull(false)
    window.addEventListener('popstate', back)
    return () => window.removeEventListener('popstate', back)
  }, [full])
  const open = () => {
    history.pushState(null, '')
    setFull(true)
  }
  return [full, open]
}

export function FullWindow(props: CommonViewerProps & { onClose?: () => void }) {
  const { onClose, className, ...rest } = props
  const dialog = useRef<HTMLDialogElement>(null)
  const t = useMemo(() => mergeLabels(rest.labels, rest.editHint), [rest.labels, rest.editHint])

  useEffect(() => {
    const el = dialog.current
    if (el && !el.open) el.showModal()
  }, [])

  return (
    <dialog
      ref={dialog}
      aria-label={rest.name}
      onClose={() => (onClose ? onClose() : history.back())}
      className={`fv-dialog fv-root${className ? ` ${className}` : ''}`}
    >
      <FileView {...rest}>
        {rest.url && (
          <a href={rest.url} target="_blank" rel="noreferrer" aria-label={t.openInNewTab} className="fv-btn fv-btn-icon">
            <ExternalLinkIcon className="fv-icon" />
          </a>
        )}
        <button type="button" aria-label={t.close} className="fv-btn fv-btn-icon" onClick={() => dialog.current?.close()}>
          <XIcon className="fv-icon" />
        </button>
      </FileView>
    </dialog>
  )
}

interface LoadedPdf {
  sourceKey: string
  pdf: PDFDocumentProxy
  bytes: Uint8Array
}

/** Name, zoom, optional PDF text editing, and pages. The children are the last buttons of the bar. */
export function FileView(props: CommonViewerProps & { children?: ReactNode }) {
  const { url, data, file, name, onSave, fontFallback = 'auto', labels, editHint, children } = props
  const t = useMemo(() => mergeLabels(labels, editHint), [labels, editHint])

  const [step, setStep] = useState(0)
  const [loaded, setLoaded] = useState<LoadedPdf | null>(null)
  const [editing, setEditing] = useState(false)
  const [inspecting, setInspecting] = useState(false)
  const [items, setItems] = useState<EditableItem[]>([])
  const [edits, setEdits] = useState<Map<string, string>>(() => new Map())
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [draftText, setDraftText] = useState('')
  const [editError, setEditError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  // Stable key that changes whenever a new `url` or `data` instance is passed in.
  const dataIdMap = useRef(new WeakMap<object, number>())
  const nextDataId = useRef(1)
  const sourceKey = (() => {
    if (data) {
      let id = dataIdMap.current.get(data)
      if (!id) {
        id = nextDataId.current++
        dataIdMap.current.set(data, id)
      }
      return `data:${id}`
    }
    return `url:${url ?? ''}`
  })()

  const zoom = ZOOMS[step] ?? 1
  const ending = file.slice(file.lastIndexOf('.') + 1).toLowerCase()
  const canShow = ending === 'pdf' || IMAGES.has(ending)
  const ready = loaded !== null && loaded.sourceKey === sourceKey
  const canEdit = ending === 'pdf' && onSave !== undefined

  const selected = selectedId ? (items.find((i) => i.id === selectedId) ?? null) : null
  const unsupported = selected ? selected.unsupportedChars(draftText) : []
  const fallback = selected?.fallbackChars ? selected.fallbackChars(draftText) : []

  // Combine committed edits with the currently open field so Save works without an extra tap.
  const effectiveEdits = new Map(edits)
  if (selected && unsupported.length === 0) {
    if (draftText === selected.text) effectiveEdits.delete(selected.id)
    else effectiveEdits.set(selected.id, draftText)
  }

  const resetEdit = () => {
    setEditing(false)
    setInspecting(false)
    setItems([])
    setEdits(new Map())
    setSelectedId(null)
    setDraftText('')
    setEditError(null)
    setSaving(false)
  }

  const startEdit = async () => {
    if (!ready || !loaded) return
    setEditing(true)
    setInspecting(true)
    setEditError(null)
    setEdits(new Map())
    setSelectedId(null)
    setDraftText('')
    try {
      const { inspectPdf } = await import('../pdfEdit.js')
      const found = await inspectPdf(loaded.bytes, { existingPdf: loaded.pdf, fontFallback })
      setItems(found)
    } catch (e: unknown) {
      setItems([])
      setEditError(e instanceof Error ? e.message : t.openForEditError)
    } finally {
      setInspecting(false)
    }
  }

  const commitSelected = (): boolean => {
    if (!selected) return true
    if (unsupported.length > 0) return false
    setEdits((prev) => {
      const next = new Map(prev)
      if (draftText === selected.text) next.delete(selected.id)
      else next.set(selected.id, draftText)
      return next
    })
    return true
  }

  const selectItem = (item: EditableItem) => {
    if (selected?.id === item.id) return
    if (selected && !commitSelected()) return
    setEditError(null)
    setSelectedId(item.id)
    setDraftText(edits.get(item.id) ?? item.text)
  }

  const finishItem = () => {
    if (!commitSelected()) return
    setSelectedId(null)
    setDraftText('')
  }

  const revertItem = () => {
    if (!selected) return
    setEdits((prev) => {
      const next = new Map(prev)
      next.delete(selected.id)
      return next
    })
    setDraftText(selected.text)
  }

  const saveEdits = async () => {
    if (!onSave || !ready || !loaded || unsupported.length > 0 || effectiveEdits.size === 0) return
    setSaving(true)
    setEditError(null)
    try {
      const { applyPdfEdits } = await import('../pdfEdit.js')
      const nextBytes = await applyPdfEdits(loaded.bytes, effectiveEdits, { fontFallback })
      const problem = await onSave(nextBytes)
      if (problem) {
        setEditError(problem)
        setSaving(false)
        return
      }
      resetEdit()
    } catch (e: unknown) {
      setEditError(e instanceof Error ? e.message : t.saveEditError)
      setSaving(false)
    }
  }

  return (
    <>
      <header className="fv-header">
        <h2 className="fv-title">{name}</h2>
        {canShow && (
          <>
            <button type="button" aria-label={t.zoomOut} className="fv-btn fv-btn-icon" disabled={step === 0} onClick={() => setStep(step - 1)}>
              <ZoomOutIcon className="fv-icon" />
            </button>
            <button type="button" aria-label={t.zoomIn} className="fv-btn fv-btn-icon" disabled={step === ZOOMS.length - 1} onClick={() => setStep(step + 1)}>
              <ZoomInIcon className="fv-icon" />
            </button>
          </>
        )}
        {canEdit && !editing && (
          <button type="button" aria-label={t.editText} className="fv-btn" disabled={!ready} onClick={() => void startEdit()}>
            <PencilIcon className="fv-icon-sm" />
            <span className="fv-btn-label-desktop">{t.editButton}</span>
          </button>
        )}
        {canEdit && editing && (
          <>
            <button type="button" className="fv-btn" disabled={saving} onClick={resetEdit}>
              {t.cancel}
            </button>
            <button
              type="button"
              className="fv-btn fv-btn-main"
              disabled={saving || inspecting || unsupported.length > 0 || effectiveEdits.size === 0}
              onClick={() => void saveEdits()}
            >
              {saving ? t.saving : t.save}
            </button>
          </>
        )}
        {children}
      </header>

      {editing && (
        <div role="region" aria-label={t.editRegionAria} className="fv-edit-panel">
          {inspecting && <p className="fv-edit-note">{t.readingEditableText}</p>}
          {editError && <p role="alert" className="fv-edit-error">{editError}</p>}
          {!inspecting && !editError && items.length === 0 && <p className="fv-edit-note">{t.noEditableText}</p>}
          {!inspecting && items.length > 0 && !selected && (
            <p className="fv-edit-note">
              {t.editHint}
              {effectiveEdits.size > 0 && ` ${t.pendingChanges(effectiveEdits.size)}`}
            </p>
          )}
          {selected && (
            <div className="fv-edit-selected">
              <div className="fv-edit-meta">
                <span className="fv-edit-meta-label">
                  {selected.kind === 'form' && selected.label ? t.formFieldLabel(selected.label) : t.pageTextLabel(selected.page)}
                </span>
                {effectiveEdits.has(selected.id) && (
                  <button type="button" className="fv-undo-btn" onClick={revertItem}>
                    <RotateCcwIcon className="fv-icon-sm" /> {t.undo}
                  </button>
                )}
              </div>
              <div className="fv-edit-controls">
                {selected.multiLine ? (
                  <textarea
                    rows={3}
                    autoFocus
                    aria-label={t.editFieldAria(selected.label)}
                    maxLength={selected.maxLen}
                    className="fv-input fv-textarea"
                    value={draftText}
                    onChange={(e) => setDraftText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        setSelectedId(null)
                        setDraftText('')
                      }
                    }}
                  />
                ) : (
                  <input
                    type="text"
                    autoFocus
                    aria-label={t.editFieldAria(selected.label)}
                    maxLength={selected.maxLen}
                    aria-invalid={unsupported.length > 0}
                    className="fv-input"
                    value={draftText}
                    onChange={(e) => setDraftText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        finishItem()
                      } else if (e.key === 'Escape') {
                        setSelectedId(null)
                        setDraftText('')
                      }
                    }}
                  />
                )}
                <button type="button" className="fv-btn" disabled={unsupported.length > 0} onClick={finishItem}>
                  <CheckIcon className="fv-icon-sm" /> {t.apply}
                </button>
              </div>
              {unsupported.length > 0 && (
                <p role="alert" className="fv-edit-error">
                  {t.unsupportedCharsError(unsupported)}
                </p>
              )}
              {unsupported.length === 0 && fallback.length > 0 && (
                <p role="status" className="fv-edit-info">
                  {t.fallbackCharsNotice(fallback)}
                </p>
              )}
            </div>
          )}
        </div>
      )}

      <div tabIndex={0} role="region" aria-label={t.pagesRegionAria} className="fv-pages-region">
        {ending === 'pdf' ? (
          <Pdf
            key={sourceKey}
            {...(url ? { url } : {})}
            {...(data ? { data } : {})}
            zoom={zoom}
            editing={editing && !inspecting}
            items={items}
            edits={effectiveEdits}
            selectedId={selectedId}
            labels={t}
            onLoaded={(pdf, bytes) => setLoaded({ sourceKey, pdf, bytes })}
            onSelect={selectItem}
          />
        ) : canShow ? (
          <Picture {...(url ? { url } : {})} {...(data ? { data } : {})} name={name} zoom={zoom} labels={t} />
        ) : (
          <Note>{t.unsupportedFileNote}</Note>
        )}
      </div>
    </>
  )
}

const Note = ({ children }: { children: ReactNode }) => <p className="fv-note">{children}</p>

const widthAt = (zoom: number) => ({ width: `calc(min(100%, 56rem) * ${zoom})` })

function Picture({ url, data, name, zoom, labels }: { url?: string; data?: Uint8Array | Blob; name: string; zoom: number; labels: ViewerLabels }) {
  const [failed, setFailed] = useState(false)
  const [blobUrl, setBlobUrl] = useState<string | null>(null)

  useEffect(() => {
    if (url || !data) {
      setBlobUrl(null)
      return
    }
    const blob = data instanceof Blob ? data : new Blob([new Uint8Array(data)])
    const next = URL.createObjectURL(blob)
    setBlobUrl(next)
    return () => URL.revokeObjectURL(next)
  }, [url, data])

  const src = url ?? blobUrl
  if (failed || !src) return <Note>{labels.pictureErrorNote}</Note>
  return <img src={src} alt={name} className="fv-picture" style={widthAt(zoom)} onError={() => setFailed(true)} />
}

function Pdf(props: {
  url?: string
  data?: Uint8Array | Blob
  zoom: number
  editing: boolean
  items: EditableItem[]
  edits: ReadonlyMap<string, string>
  selectedId: string | null
  labels: ViewerLabels
  onLoaded: (pdf: PDFDocumentProxy, bytes: Uint8Array) => void
  onSelect: (item: EditableItem) => void
}) {
  const { url, data, zoom, editing, items, edits, selectedId, labels, onSelect } = props
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null)
  const [error, setError] = useState<string | null>(null)
  const onLoaded = useRef(props.onLoaded)
  useEffect(() => {
    onLoaded.current = props.onLoaded
  })

  useEffect(() => {
    const stop = new AbortController()
    let close: (() => Promise<void>) | null = null
    const open = async () => {
      const { openPdf } = await import('../pdf.js')
      let bytes: Uint8Array
      if (data) {
        bytes = data instanceof Uint8Array ? new Uint8Array(data) : new Uint8Array(await data.arrayBuffer())
      } else if (url) {
        const response = await fetch(url, { signal: stop.signal })
        if (!response.ok) {
          setError(response.status === 401 ? labels.unauthorizedError : labels.notFoundError)
          return
        }
        bytes = new Uint8Array(await response.arrayBuffer())
      } else {
        setError(labels.notFoundError)
        return
      }
      if (stop.signal.aborted) return
      // Pass a copy: pdfjs transfers the buffer to its worker and detaches it.
      const task = openPdf(new Uint8Array(bytes))
      close = () => task.destroy()
      const opened = await task.promise
      if (!stop.signal.aborted) {
        setPdf(opened)
        onLoaded.current(opened, bytes)
      }
    }
    open().catch((e: unknown) => {
      if (stop.signal.aborted) return
      setError(e instanceof Error && e.name === 'PasswordException' ? labels.passwordError : labels.pdfLoadError)
    })
    return () => {
      stop.abort()
      void close?.()
    }
  }, [url, data, labels])

  if (error) return <div role="alert"><Note>{error}</Note></div>
  if (!pdf) return <Note>{labels.opening}</Note>
  return (
    <div className="fv-pages-stack">
      {Array.from({ length: pdf.numPages }, (_, n) => {
        const number = n + 1
        return (
          <Page
            key={n}
            pdf={pdf}
            number={number}
            zoom={zoom}
            editing={editing}
            items={editing ? items.filter((i) => i.page === number) : []}
            edits={edits}
            selectedId={selectedId}
            labels={labels}
            onSelect={onSelect}
          />
        )
      })}
    </div>
  )
}

/** Draws itself when it comes near the window, and gives the memory back when it leaves. */
function Page(props: {
  pdf: PDFDocumentProxy
  number: number
  zoom: number
  editing: boolean
  items: EditableItem[]
  edits: ReadonlyMap<string, string>
  selectedId: string | null
  labels: ViewerLabels
  onSelect: (item: EditableItem) => void
}) {
  const { pdf, number, zoom, editing, items, edits, selectedId, labels, onSelect } = props
  const box = useRef<HTMLDivElement>(null)
  const [page, setPage] = useState<PDFPageProxy | null>(null)
  const [near, setNear] = useState(false)
  const [width, setWidth] = useState(0)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const element = box.current
    if (!element) return
    const seen = new IntersectionObserver(([entry]) => setNear(entry?.isIntersecting ?? false), { root: element.closest('[role=region]'), rootMargin: '100% 0px' })
    const sized = new ResizeObserver(([entry]) => setWidth(Math.round(entry?.contentRect.width ?? 0)))
    seen.observe(element)
    sized.observe(element)
    return () => {
      seen.disconnect()
      sized.disconnect()
    }
  }, [])

  useEffect(() => {
    if (!near || page) return
    let ended = false
    pdf.getPage(number).then(
      (p) => !ended && setPage(p),
      () => !ended && setFailed(true),
    )
    return () => {
      ended = true
    }
  }, [pdf, number, near, page])

  useEffect(() => {
    const element = box.current
    if (!element || !page) return
    if (!near) {
      element.replaceChildren()
      return
    }
    if (width === 0) return
    let cancel: (() => void) | null = null
    let ended = false
    const draw = async () => {
      const { FORMS, scaleFor } = await import('../pdf.js')
      if (ended) return
      const viewport = page.getViewport({ scale: scaleFor(page.getViewport({ scale: 1 }), width, window.devicePixelRatio) })
      const canvas = document.createElement('canvas')
      canvas.width = Math.floor(viewport.width)
      canvas.height = Math.floor(viewport.height)
      canvas.className = 'fv-canvas'
      const task = page.render({ canvas, viewport, annotationMode: FORMS })
      cancel = () => task.cancel()
      await task.promise
      if (!ended) element.replaceChildren(canvas)
    }
    draw().catch(() => {
      if (!ended) setFailed(true)
    })
    return () => {
      ended = true
      cancel?.()
    }
  }, [page, near, width])

  const size = page?.getViewport({ scale: 1 })
  const overlayViewport = editing && page && size && width > 0 ? page.getViewport({ scale: width / size.width }) : null

  return (
    <div className="fv-page" style={{ ...widthAt(zoom), aspectRatio: size ? `${size.width} / ${size.height}` : '210 / 297' }}>
      {failed ? <p className="fv-page-error">{labels.pageLoadError(number)}</p> : <div ref={box} role="img" aria-label={labels.pageAria(number, pdf.numPages)} className="fv-page-canvas-wrap" />}
      {overlayViewport && items.length > 0 && (
        <div className="fv-overlay">
          {items.map((item) => {
            const [rx1, ry1, rx2, ry2] = item.rect
            const p1 = overlayViewport.convertToViewportPoint(rx1, ry1)
            const p2 = overlayViewport.convertToViewportPoint(rx2, ry2)
            const x1 = Number(p1[0] ?? 0)
            const y1 = Number(p1[1] ?? 0)
            const x2 = Number(p2[0] ?? 0)
            const y2 = Number(p2[1] ?? 0)
            const left = Math.min(x1, x2)
            const top = Math.min(y1, y2)
            const boxWidth = Math.max(Math.abs(x2 - x1), 16)
            const boxHeight = Math.max(Math.abs(y2 - y1), 14)
            const current = edits.get(item.id) ?? item.text
            const modified = edits.has(item.id)
            const active = selectedId === item.id
            const label = labels.overlayItemAria(current, item.label)
            return (
              <button
                key={item.id}
                type="button"
                aria-label={label}
                aria-pressed={active}
                onClick={() => onSelect(item)}
                style={{ left, top, width: boxWidth, height: boxHeight, fontSize: `${Math.max(10, Math.min(boxHeight * 0.78, 22))}px` }}
                className={`fv-overlay-item${active ? ' is-active' : modified ? ' is-modified' : ''}`}
              >
                {modified && !active ? <span className="fv-overlay-text">{current}</span> : null}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
