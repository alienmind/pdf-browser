import {
  decodePDFRawStream,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFStream,
  type PDFContext,
  type StandardFonts,
} from 'pdf-lib'

import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { buildFontCodec, encodeWinAnsi, formatPdfString, winAnsiUnsupported, type FontCodec } from './pdfFont.js'

export type EditableKind = 'form' | 'text'

export type FontFallbackMode = 'auto' | 'none'

export interface EditableItem {
  id: string
  kind: EditableKind
  /** 1-based page number. */
  page: number
  /** Bounding box in PDF user space: [x1, y1, x2, y2]. */
  rect: [number, number, number, number]
  /** Current text in the PDF. */
  text: string
  /** Optional form field name. */
  label?: string
  /** Multi-line form field. */
  multiLine?: boolean
  /** Maximum characters for a form field, when defined. */
  maxLen?: number
  /** Characters in `next` that cannot be encoded (blocks saving). */
  unsupportedChars: (next: string) => string[]
  /** Characters in `next` missing from the PDF's own font that will fall back to a standard font. */
  fallbackChars?: (next: string) => string[]
}

export class PdfEditError extends Error {}

export type OpenPdfFn = (data: Uint8Array) => PDFDocumentLoadingTask

export interface InspectPdfOptions {
  existingPdf?: PDFDocumentProxy
  open?: OpenPdfFn
  /** Whether edits with characters missing from a subsetted font may fall back to a standard Type1 font (default: 'auto'). */
  fontFallback?: FontFallbackMode
}

export interface ApplyPdfEditsOptions {
  open?: OpenPdfFn
  /** Whether edits with characters missing from a subsetted font may fall back to a standard Type1 font (default: 'auto'). */
  fontFallback?: FontFallbackMode
}

async function resolveOpenPdf(open?: OpenPdfFn): Promise<OpenPdfFn> {
  if (open) return open
  return (await import('./pdf.js')).openPdf
}

type Matrix = readonly [number, number, number, number, number, number]
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0]

function multiply(a: Matrix, b: Matrix): Matrix {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ]
}

function applyPoint(m: Matrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]
}

function boxOf(rm: Matrix, x0: number, y0: number, x1: number, y1: number): [number, number, number, number] {
  const pts = [applyPoint(rm, x0, y0), applyPoint(rm, x1, y0), applyPoint(rm, x1, y1), applyPoint(rm, x0, y1)]
  const xs = pts.map((p) => p[0])
  const ys = pts.map((p) => p[1])
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
}

type Token =
  | { kind: 'string'; start: number; end: number; bytes: Uint8Array }
  | { kind: 'array'; start: number; end: number; items: Token[] }
  | { kind: 'name'; start: number; end: number; value: string }
  | { kind: 'number'; start: number; end: number; value: number }
  | { kind: 'op'; start: number; end: number; value: string }
  | { kind: 'other'; start: number; end: number }

const isWhite = (b: number) => b === 0x00 || b === 0x09 || b === 0x0a || b === 0x0c || b === 0x0d || b === 0x20
const isDelim = (b: number) =>
  isWhite(b) || b === 0x28 || b === 0x29 || b === 0x3c || b === 0x3e || b === 0x5b || b === 0x5d || b === 0x7b || b === 0x7d || b === 0x2f || b === 0x25

function decodeLiteralString(data: Uint8Array, start: number): { end: number; bytes: Uint8Array } {
  const out: number[] = []
  let i = start + 1
  let depth = 1
  while (i < data.length && depth > 0) {
    const b = data[i] ?? 0
    if (b === 0x5c) {
      i += 1
      const next = data[i] ?? 0
      if (next === 0x6e) out.push(0x0a)
      else if (next === 0x72) out.push(0x0d)
      else if (next === 0x74) out.push(0x09)
      else if (next === 0x62) out.push(0x08)
      else if (next === 0x66) out.push(0x0c)
      else if (next === 0x0d) {
        if (data[i + 1] === 0x0a) i += 1
      } else if (next === 0x0a) {
        // Line continuation: emit nothing.
      } else if (next >= 0x30 && next <= 0x37) {
        let oct = next - 0x30
        for (let k = 0; k < 2; k++) {
          const d = data[i + 1] ?? -1
          if (d >= 0x30 && d <= 0x37) {
            oct = oct * 8 + (d - 0x30)
            i += 1
          } else break
        }
        out.push(oct & 0xff)
      } else {
        out.push(next)
      }
      i += 1
      continue
    }
    if (b === 0x28) {
      depth += 1
      out.push(b)
    } else if (b === 0x29) {
      depth -= 1
      if (depth > 0) out.push(b)
    } else {
      out.push(b)
    }
    i += 1
  }
  return { end: i, bytes: new Uint8Array(out) }
}

function decodeHexString(data: Uint8Array, start: number): { end: number; bytes: Uint8Array } {
  const nibbles: number[] = []
  let i = start + 1
  while (i < data.length) {
    const b = data[i] ?? 0
    i += 1
    if (b === 0x3e) break
    if (b >= 0x30 && b <= 0x39) nibbles.push(b - 0x30)
    else if (b >= 0x41 && b <= 0x46) nibbles.push(b - 0x37)
    else if (b >= 0x61 && b <= 0x66) nibbles.push(b - 0x57)
  }
  if (nibbles.length % 2 === 1) nibbles.push(0)
  const out = new Uint8Array(nibbles.length / 2)
  for (let k = 0; k < out.length; k++) out[k] = ((nibbles[k * 2] ?? 0) << 4) | (nibbles[k * 2 + 1] ?? 0)
  return { end: i, bytes: out }
}

function decodeName(data: Uint8Array, start: number): { end: number; value: string } {
  let i = start + 1
  let out = ''
  while (i < data.length && !isDelim(data[i] ?? 0)) {
    const b = data[i] ?? 0
    if (b === 0x23 && i + 2 < data.length) {
      const hex = String.fromCharCode(data[i + 1] ?? 0, data[i + 2] ?? 0)
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
        out += String.fromCharCode(parseInt(hex, 16))
        i += 3
        continue
      }
    }
    out += String.fromCharCode(b)
    i += 1
  }
  return { end: i, value: out }
}

function skipInlineImage(data: Uint8Array, from: number): number {
  let i = from
  while (i + 2 < data.length) {
    if (data[i] === 0x49 && data[i + 1] === 0x44 && isWhite(data[i + 2] ?? 0)) {
      i += 3
      break
    }
    i += 1
  }
  while (i + 2 <= data.length) {
    const prev = data[i - 1] ?? 0x20
    const next = data[i + 2]
    if (isWhite(prev) && data[i] === 0x45 && data[i + 1] === 0x49 && (next === undefined || isWhite(next))) {
      return i + 2
    }
    i += 1
  }
  return data.length
}

function readToken(data: Uint8Array, from: number): { token: Token | null; next: number } {
  let i = from
  while (i < data.length) {
    const b = data[i] ?? 0
    if (isWhite(b)) {
      i += 1
      continue
    }
    if (b === 0x25) {
      while (i < data.length && data[i] !== 0x0a && data[i] !== 0x0d) i += 1
      continue
    }
    break
  }
  if (i >= data.length) return { token: null, next: i }
  const b = data[i] ?? 0

  if (b === 0x28) {
    const { end, bytes } = decodeLiteralString(data, i)
    return { token: { kind: 'string', start: i, end, bytes }, next: end }
  }
  if (b === 0x3c) {
    if (data[i + 1] === 0x3c) {
      const start = i
      i += 2
      let depth = 1
      while (i < data.length && depth > 0) {
        if (data[i] === 0x28) {
          i = decodeLiteralString(data, i).end
        } else if (data[i] === 0x3c && data[i + 1] === 0x3c) {
          depth += 1
          i += 2
        } else if (data[i] === 0x3e && data[i + 1] === 0x3e) {
          depth -= 1
          i += 2
        } else {
          i += 1
        }
      }
      return { token: { kind: 'other', start, end: i }, next: i }
    }
    const { end, bytes } = decodeHexString(data, i)
    return { token: { kind: 'string', start: i, end, bytes }, next: end }
  }
  if (b === 0x5b) {
    const start = i
    i += 1
    const items: Token[] = []
    while (i < data.length) {
      while (i < data.length && isWhite(data[i] ?? 0)) i += 1
      if (data[i] === 0x5d) {
        i += 1
        break
      }
      const child = readToken(data, i)
      if (!child.token) break
      items.push(child.token)
      i = child.next
    }
    return { token: { kind: 'array', start, end: i, items }, next: i }
  }
  if (b === 0x2f) {
    const { end, value } = decodeName(data, i)
    return { token: { kind: 'name', start: i, end, value }, next: end }
  }
  if (b === 0x5d || b === 0x3e || b === 0x7b || b === 0x7d) {
    return { token: { kind: 'other', start: i, end: i + 1 }, next: i + 1 }
  }

  const start = i
  while (i < data.length && !isDelim(data[i] ?? 0)) i += 1
  const word = new TextDecoder('latin1').decode(data.subarray(start, i))
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) {
    return { token: { kind: 'number', start, end: i, value: Number(word) }, next: i }
  }
  return { token: { kind: 'op', start, end: i, value: word }, next: i }
}

function tokenizeStream(data: Uint8Array): Token[] {
  const tokens: Token[] = []
  let i = 0
  while (i < data.length) {
    const { token, next } = readToken(data, i)
    if (!token) break
    if (token.kind === 'op' && token.value === 'BI') {
      i = skipInlineImage(data, next)
      continue
    }
    tokens.push(token)
    i = next
  }
  return tokens
}

interface StreamRecord {
  key: string
  ref: PDFRef | null
  stream: PDFStream
  rawBytes: Uint8Array
  directPage?: { pageNode: PDFDict; arrayIndex: number | null }
}

interface TextPatchTarget {
  id: string
  page: number
  rect: [number, number, number, number]
  text: string
  streamKey: string
  replaceStart: number
  replaceEnd: number
  opKind: 'Tj' | "'" | '"' | 'TJ'
  opStart: number
  opEnd: number
  tjArrayStart: number | null
  tjArrayEnd: number | null
  quoteAw: number | null
  quoteAc: number | null
  tjOpEnd: number | null
  isArraySlice: boolean
  fontName: string
  fontSize: number
  resources: PDFDict | null
  codec: FontCodec
  spaceGap: number | null
}

interface GraphicsState {
  ctm: Matrix
  fontName: string | null
  fontSize: number
  tc: number
  tw: number
  tz: number
  tl: number
  ts: number
}

const cloneState = (s: GraphicsState): GraphicsState => ({ ...s })

function lookup(context: PDFContext, obj: unknown): unknown {
  return obj instanceof PDFRef ? context.lookup(obj) : obj
}

function decodeStreamBytes(stream: PDFStream): Uint8Array | null {
  try {
    return stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : stream.getContents()
  } catch {
    return null
  }
}

function findPageResources(context: PDFContext, pageNode: PDFDict): PDFDict | null {
  let cur: PDFDict | null = pageNode
  while (cur) {
    const res = lookup(context, cur.get(PDFName.of('Resources')))
    if (res instanceof PDFDict) return res
    const parent = lookup(context, cur.get(PDFName.of('Parent')))
    cur = parent instanceof PDFDict ? parent : null
  }
  return null
}

function formatPdfNumber(n: number): string {
  if (!Number.isFinite(n)) return '0'
  const rounded = Math.round(n * 1_000_000) / 1_000_000
  return Object.is(rounded, -0) ? '0' : String(rounded)
}

function trimAsciiWhite(bytes: Uint8Array): Uint8Array {
  let start = 0
  let end = bytes.length
  while (start < end && isWhite(bytes[start] ?? 0)) start += 1
  while (end > start && isWhite(bytes[end - 1] ?? 0)) end -= 1
  return bytes.subarray(start, end)
}

function readFonts(context: PDFContext, resources: PDFDict | null, cache: Map<PDFDict, FontCodec>): Map<string, FontCodec> {
  const map = new Map<string, FontCodec>()
  if (!resources) return map
  const fontDict = lookup(context, resources.get(PDFName.of('Font')))
  if (!(fontDict instanceof PDFDict)) return map
  for (const [key, val] of fontDict.entries()) {
    const resolved = lookup(context, val)
    if (!(resolved instanceof PDFDict)) continue
    let codec = cache.get(resolved)
    if (!codec) {
      codec = buildFontCodec(resolved, context)
      cache.set(resolved, codec)
    }
    map.set(key.decodeText(), codec)
  }
  return map
}

function readMatrix(context: PDFContext, obj: unknown): Matrix {
  const arr = lookup(context, obj)
  if (!(arr instanceof PDFArray) || arr.size() < 6) return IDENTITY
  const nums: number[] = []
  for (let i = 0; i < 6; i++) {
    const v = lookup(context, arr.get(i))
    if (!(v instanceof PDFNumber)) return IDENTITY
    nums.push(v.asNumber())
  }
  return [nums[0] ?? 1, nums[1] ?? 0, nums[2] ?? 0, nums[3] ?? 1, nums[4] ?? 0, nums[5] ?? 0]
}

const COLUMN_GAP = 600
const WORD_GAP = -180

function extractContentTargets(doc: PDFDocument): { streams: Map<string, StreamRecord>; targets: TextPatchTarget[] } {
  const context = doc.context
  const streams = new Map<string, StreamRecord>()
  const targets: TextPatchTarget[] = []
  const codecCache = new Map<PDFDict, FontCodec>()
  const pages = doc.getPages()

  const walkStream = (
    pageNumber: number,
    streamRec: StreamRecord,
    resources: PDFDict | null,
    state: GraphicsState,
    visitedXObjects: Set<string>,
    runCounter: { n: number },
  ) => {
    const fonts = readFonts(context, resources, codecCache)
    const tokens = tokenizeStream(streamRec.rawBytes)
    const stack: GraphicsState[] = []
    const operands: Token[] = []
    let inText = false
    let tm: Matrix = IDENTITY
    let tlm: Matrix = IDENTITY

    const num = (idx: number): number | null => {
      const tok = operands[idx]
      return tok?.kind === 'number' ? tok.value : null
    }

    const advanceOf = (codes: number[], codec: FontCodec): number => {
      let width = 0
      const tz = state.tz / 100
      for (const code of codes) {
        const w = (codec.widthOf(code) / 1000) * state.fontSize
        const wordSpace = code === 0x20 ? state.tw : 0
        width += (w + state.tc + wordSpace) * tz
      }
      return width
    }

    const emitSingleString = (
      strTok: Extract<Token, { kind: 'string' }>,
      opKind: 'Tj' | "'" | '"',
      opStart: number,
      opEnd: number,
      quoteAw: number | null = null,
      quoteAc: number | null = null,
    ) => {
      const fontName = state.fontName
      const codec = fontName ? fonts.get(fontName) : undefined
      if (!codec || !fontName || state.fontSize === 0) return
      const { text, codes } = codec.decode(strTok.bytes)
      const adv = advanceOf(codes, codec)
      const rm = multiply(state.ctm, tm)
      const yMin = (codec.descent / 1000) * state.fontSize + state.ts
      const yMax = (codec.ascent / 1000) * state.fontSize + state.ts
      if (text.trim().length > 0) {
        const id = `text:${pageNumber}:${runCounter.n++}`
        targets.push({
          id,
          page: pageNumber,
          rect: boxOf(rm, 0, yMin, Math.max(adv, state.fontSize * 0.4), yMax),
          text,
          streamKey: streamRec.key,
          replaceStart: strTok.start,
          replaceEnd: strTok.end,
          opKind,
          opStart,
          opEnd,
          tjArrayStart: null,
          tjArrayEnd: null,
          quoteAw,
          quoteAc,
          tjOpEnd: opKind === 'Tj' ? opEnd : null,
          isArraySlice: false,
          fontName,
          fontSize: state.fontSize,
          resources,
          codec,
          spaceGap: codec.hasSpaceGlyph ? null : -250,
        })
      }
      tm = multiply(tm, [1, 0, 0, 1, adv, 0])
    }

    const emitTjArray = (arrTok: Extract<Token, { kind: 'array' }>, opEnd: number) => {
      const fontName = state.fontName
      const codec = fontName ? fonts.get(fontName) : undefined
      if (!codec || !fontName || state.fontSize === 0) return
      const tz = state.tz / 100
      const yMin = (codec.descent / 1000) * state.fontSize + state.ts
      const yMax = (codec.ascent / 1000) * state.fontSize + state.ts

      let segText = ''
      let segStartX = 0
      let curX = 0
      let segByteStart = -1
      let segByteEnd = -1
      let segSpaceGap: number | null = codec.hasSpaceGlyph ? null : -250
      const baseTm = tm

      const flushSegment = () => {
        if (segByteStart >= 0 && segText.trim().length > 0) {
          const rm = multiply(state.ctm, multiply(baseTm, [1, 0, 0, 1, segStartX, 0]))
          const width = Math.max(curX - segStartX, state.fontSize * 0.4)
          const id = `text:${pageNumber}:${runCounter.n++}`
          targets.push({
            id,
            page: pageNumber,
            rect: boxOf(rm, 0, yMin, width, yMax),
            text: segText,
            streamKey: streamRec.key,
            replaceStart: segByteStart,
            replaceEnd: segByteEnd,
            opKind: 'TJ',
            opStart: arrTok.start,
            opEnd,
            tjArrayStart: arrTok.start,
            tjArrayEnd: arrTok.end,
            quoteAw: null,
            quoteAc: null,
            tjOpEnd: null,
            isArraySlice: true,
            fontName,
            fontSize: state.fontSize,
            resources,
            codec,
            spaceGap: segSpaceGap,
          })
        }
        segText = ''
        segByteStart = -1
        segByteEnd = -1
        segSpaceGap = codec.hasSpaceGlyph ? null : -250
      }

      for (const item of arrTok.items) {
        if (item.kind === 'string') {
          const { text, codes } = codec.decode(item.bytes)
          const adv = advanceOf(codes, codec)
          if (segByteStart < 0) {
            segStartX = curX
            segByteStart = item.start
          }
          segText += text
          segByteEnd = item.end
          curX += adv
        } else if (item.kind === 'number') {
          const dx = (-item.value / 1000) * state.fontSize * tz
          if (Math.abs(item.value) >= COLUMN_GAP) {
            flushSegment()
            curX += dx
            segStartX = curX
          } else {
            if (item.value <= WORD_GAP && segByteStart >= 0 && !segText.endsWith(' ')) {
              segText += ' '
              if (!codec.hasSpaceGlyph) segSpaceGap = Math.round(item.value)
            }
            curX += dx
          }
        }
      }
      flushSegment()
      tm = multiply(baseTm, [1, 0, 0, 1, curX, 0])
    }

    for (const tok of tokens) {
      if (tok.kind !== 'op') {
        operands.push(tok)
        continue
      }
      const op = tok.value
      switch (op) {
        case 'q':
          stack.push(cloneState(state))
          break
        case 'Q': {
          const prev = stack.pop()
          if (prev) Object.assign(state, prev)
          break
        }
        case 'cm': {
          const m = [num(0), num(1), num(2), num(3), num(4), num(5)]
          if (m.every((v) => v !== null)) {
            state.ctm = multiply(state.ctm, m as unknown as Matrix)
          }
          break
        }
        case 'BT':
          inText = true
          tm = IDENTITY
          tlm = IDENTITY
          break
        case 'ET':
          inText = false
          break
        case 'Tf': {
          const nameTok = operands[0]
          const size = num(1)
          if (nameTok?.kind === 'name' && size !== null) {
            state.fontName = nameTok.value
            state.fontSize = size
          }
          break
        }
        case 'Tc': {
          const v = num(0)
          if (v !== null) state.tc = v
          break
        }
        case 'Tw': {
          const v = num(0)
          if (v !== null) state.tw = v
          break
        }
        case 'Tz': {
          const v = num(0)
          if (v !== null) state.tz = v
          break
        }
        case 'TL': {
          const v = num(0)
          if (v !== null) state.tl = v
          break
        }
        case 'Ts': {
          const v = num(0)
          if (v !== null) state.ts = v
          break
        }
        case 'Tm': {
          const m = [num(0), num(1), num(2), num(3), num(4), num(5)]
          if (m.every((v) => v !== null)) {
            tm = m as unknown as Matrix
            tlm = tm
          }
          break
        }
        case 'Td': {
          const tx = num(0)
          const ty = num(1)
          if (tx !== null && ty !== null) {
            tlm = multiply(tlm, [1, 0, 0, 1, tx, ty])
            tm = tlm
          }
          break
        }
        case 'TD': {
          const tx = num(0)
          const ty = num(1)
          if (tx !== null && ty !== null) {
            state.tl = -ty
            tlm = multiply(tlm, [1, 0, 0, 1, tx, ty])
            tm = tlm
          }
          break
        }
        case 'T*':
          tlm = multiply(tlm, [1, 0, 0, 1, 0, -state.tl])
          tm = tlm
          break
        case 'Tj': {
          const strTok = operands[0]
          if (inText && strTok?.kind === 'string') emitSingleString(strTok, 'Tj', strTok.start, tok.end)
          break
        }
        case "'": {
          const strTok = operands[0]
          if (inText && strTok?.kind === 'string') {
            tlm = multiply(tlm, [1, 0, 0, 1, 0, -state.tl])
            tm = tlm
            emitSingleString(strTok, "'", strTok.start, tok.end)
          }
          break
        }
        case '"': {
          const aw = num(0)
          const ac = num(1)
          const strTok = operands[2]
          const firstTok = operands[0]
          if (inText && aw !== null && ac !== null && strTok?.kind === 'string' && firstTok) {
            state.tw = aw
            state.tc = ac
            tlm = multiply(tlm, [1, 0, 0, 1, 0, -state.tl])
            tm = tlm
            emitSingleString(strTok, '"', firstTok.start, tok.end, aw, ac)
          }
          break
        }
        case 'TJ': {
          const arrTok = operands[0]
          if (inText && arrTok?.kind === 'array') emitTjArray(arrTok, tok.end)
          break
        }
        case 'Do': {
          const nameTok = operands[0]
          if (nameTok?.kind === 'name' && resources) {
            const xobjs = lookup(context, resources.get(PDFName.of('XObject')))
            if (xobjs instanceof PDFDict) {
              const entry = xobjs.get(PDFName.of(nameTok.value))
              const ref = entry instanceof PDFRef ? entry : null
              const resolved = lookup(context, entry)
              if (resolved instanceof PDFStream) {
                const sub = lookup(context, resolved.dict.get(PDFName.of('Subtype')))
                if (sub instanceof PDFName && sub.decodeText() === 'Form') {
                  const xKey = ref ? `xobj:${ref.tag}` : `xobj:${streamRec.key}:${nameTok.value}`
                  if (!visitedXObjects.has(xKey)) {
                    const xBytes = decodeStreamBytes(resolved)
                    if (xBytes) {
                      let xRec = streams.get(xKey)
                      if (!xRec) {
                        xRec = { key: xKey, ref, stream: resolved, rawBytes: xBytes }
                        streams.set(xKey, xRec)
                      }
                      const formRes = lookup(context, resolved.dict.get(PDFName.of('Resources')))
                      const nextRes = formRes instanceof PDFDict ? formRes : resources
                      const saved = cloneState(state)
                      state.ctm = multiply(state.ctm, readMatrix(context, resolved.dict.get(PDFName.of('Matrix'))))
                      visitedXObjects.add(xKey)
                      walkStream(pageNumber, xRec, nextRes, state, visitedXObjects, runCounter)
                      visitedXObjects.delete(xKey)
                      Object.assign(state, saved)
                    }
                  }
                }
              }
            }
          }
          break
        }
        default:
          break
      }
      operands.length = 0
    }
  }

  for (let p = 0; p < pages.length; p++) {
    const page = pages[p]
    if (!page) continue
    const pageNumber = p + 1
    const resources = findPageResources(context, page.node)
    const contentsEntry = page.node.get(PDFName.of('Contents'))
    const resolvedContents = lookup(context, contentsEntry)

    const pageStreams: StreamRecord[] = []
    if (resolvedContents instanceof PDFStream) {
      const rawBytes = decodeStreamBytes(resolvedContents)
      if (rawBytes) {
        const ref = contentsEntry instanceof PDFRef ? contentsEntry : null
        const key = ref ? `ref:${ref.tag}` : `page:${pageNumber}:single`
        const rec: StreamRecord = ref
          ? { key, ref, stream: resolvedContents, rawBytes }
          : { key, ref: null, stream: resolvedContents, rawBytes, directPage: { pageNode: page.node, arrayIndex: null } }
        streams.set(key, rec)
        pageStreams.push(rec)
      }
    } else if (resolvedContents instanceof PDFArray) {
      for (let i = 0; i < resolvedContents.size(); i++) {
        const item = resolvedContents.get(i)
        const ref = item instanceof PDFRef ? item : null
        const resolved = lookup(context, item)
        if (!(resolved instanceof PDFStream)) continue
        const rawBytes = decodeStreamBytes(resolved)
        if (!rawBytes) continue
        const key = ref ? `ref:${ref.tag}` : `page:${pageNumber}:idx:${i}`
        const rec: StreamRecord = ref
          ? { key, ref, stream: resolved, rawBytes }
          : { key, ref: null, stream: resolved, rawBytes, directPage: { pageNode: page.node, arrayIndex: i } }
        streams.set(key, rec)
        pageStreams.push(rec)
      }
    }

    const state: GraphicsState = { ctm: IDENTITY, fontName: null, fontSize: 0, tc: 0, tw: 0, tz: 100, tl: 0, ts: 0 }
    const runCounter = { n: 0 }
    for (const s of pageStreams) {
      walkStream(pageNumber, s, resources, state, new Set(), runCounter)
    }
  }

  return { streams, targets }
}

interface FormAnnot {
  id: string
  annotId: string
  page: number
  fieldName: string
  ordinal: number
  rect: [number, number, number, number]
  text: string
  multiLine: boolean
  maxLen: number | undefined
}

async function extractFormAnnots(pdf: PDFDocumentProxy): Promise<FormAnnot[]> {
  const out: FormAnnot[] = []
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n)
    const annots = await page.getAnnotations()
    const seen = new Map<string, number>()
    for (const raw of annots) {
      const a = raw as {
        id?: unknown
        subtype?: unknown
        fieldType?: unknown
        fieldName?: unknown
        fieldValue?: unknown
        rect?: unknown
        readOnly?: unknown
        password?: unknown
        multiLine?: unknown
        maxLen?: unknown
      }
      if (a.subtype !== 'Widget' || a.fieldType !== 'Tx' || a.readOnly === true || a.password === true) continue
      if (typeof a.id !== 'string' || !Array.isArray(a.rect) || a.rect.length < 4) continue
      const rect: [number, number, number, number] = [Number(a.rect[0]), Number(a.rect[1]), Number(a.rect[2]), Number(a.rect[3])]
      const fieldName = typeof a.fieldName === 'string' ? a.fieldName : a.id
      const ordinal = seen.get(fieldName) ?? 0
      seen.set(fieldName, ordinal + 1)
      out.push({
        id: `form:${n}:${ordinal}:${fieldName}`,
        annotId: a.id,
        page: n,
        fieldName,
        ordinal,
        rect,
        text: typeof a.fieldValue === 'string' ? a.fieldValue : '',
        multiLine: a.multiLine === true,
        maxLen: typeof a.maxLen === 'number' && a.maxLen > 0 ? a.maxLen : undefined,
      })
    }
  }
  return out
}

function canEncodeNatively(target: TextPatchTarget, nextText: string): boolean {
  const allowSpaceGap = target.spaceGap !== null && (target.isArraySlice || target.tjOpEnd !== null)
  return target.codec.unsupported(nextText, allowSpaceGap).length === 0
}

function buildFallbackDrawBytes(target: TextPatchTarget, nextText: string, fallbackFontName: string, includePrefix: boolean): Uint8Array {
  const winAnsiBytes = encodeWinAnsi(nextText)
  if (!winAnsiBytes) {
    const missing = winAnsiUnsupported(nextText)
    throw new PdfEditError(`Cannot encode characters: ${missing.map((c) => `"${c}"`).join(', ')}.`)
  }
  const enc = new TextEncoder()
  const sizeStr = formatPdfNumber(target.fontSize)
  const fbTf = `${PDFName.of(fallbackFontName).toString()} ${sizeStr} Tf`
  const origTf = `${PDFName.of(target.fontName).toString()} ${sizeStr} Tf`
  let prefix = ''
  if (includePrefix && target.opKind === "'") {
    prefix = 'T* '
  } else if (includePrefix && target.opKind === '"' && target.quoteAw !== null && target.quoteAc !== null) {
    prefix = `${formatPdfNumber(target.quoteAw)} Tw ${formatPdfNumber(target.quoteAc)} Tc T* `
  }
  return concatBytes([
    enc.encode(`${prefix}${fbTf} `),
    formatPdfString(winAnsiBytes, false),
    enc.encode(` Tj ${origTf}`),
  ])
}

function encodeReplacement(target: TextPatchTarget, nextText: string): { start: number; end: number; bytes: Uint8Array } {
  const parts = target.codec.encode(nextText, target.spaceGap)
  if (!parts) {
    const missing = target.codec.unsupported(nextText, target.spaceGap !== null)
    throw new PdfEditError(`The font in this text does not include: ${missing.map((c) => `"${c}"`).join(', ')}.`)
  }
  const hasGaps = parts.some((p) => p.kind === 'gap')
  const enc = new TextEncoder()

  if (target.isArraySlice) {
    const chunks: Uint8Array[] = []
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) chunks.push(enc.encode(' '))
      const p = parts[i]
      if (!p) continue
      if (p.kind === 'bytes' && p.bytes) chunks.push(formatPdfString(p.bytes, target.codec.preferHex))
      else if (p.kind === 'gap') chunks.push(enc.encode(String(p.gap ?? -250)))
    }
    return { start: target.replaceStart, end: target.replaceEnd, bytes: concatBytes(chunks) }
  }

  if (hasGaps) {
    if (target.tjOpEnd === null) {
      throw new PdfEditError('This font does not include a space character for this line.')
    }
    const chunks: Uint8Array[] = [enc.encode('[')]
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) chunks.push(enc.encode(' '))
      const p = parts[i]
      if (!p) continue
      if (p.kind === 'bytes' && p.bytes) chunks.push(formatPdfString(p.bytes, target.codec.preferHex))
      else if (p.kind === 'gap') chunks.push(enc.encode(String(p.gap ?? -250)))
    }
    chunks.push(enc.encode('] TJ'))
    return { start: target.replaceStart, end: target.tjOpEnd, bytes: concatBytes(chunks) }
  }

  const raw = parts[0]?.bytes ?? new Uint8Array(0)
  return { start: target.replaceStart, end: target.replaceEnd, bytes: formatPdfString(raw, target.codec.preferHex) }
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0
  for (const p of parts) total += p.length
  const out = new Uint8Array(total)
  let offset = 0
  for (const p of parts) {
    out.set(p, offset)
    offset += p.length
  }
  return out
}

function spliceBytes(original: Uint8Array, patches: { start: number; end: number; bytes: Uint8Array }[]): Uint8Array {
  const sorted = [...patches].sort((a, b) => a.start - b.start)
  const parts: Uint8Array[] = []
  let cursor = 0
  for (const p of sorted) {
    if (p.start < cursor) continue
    if (p.start > cursor) parts.push(original.subarray(cursor, p.start))
    parts.push(p.bytes)
    cursor = p.end
  }
  if (cursor < original.length) parts.push(original.subarray(cursor))
  return concatBytes(parts)
}

function rebuildStream(doc: PDFDocument, original: PDFStream, patchedBytes: Uint8Array): PDFRawStream {
  const copy = original.dict.clone(doc.context)
  copy.delete(PDFName.of('Filter'))
  copy.delete(PDFName.of('DecodeParms'))
  copy.delete(PDFName.of('Length'))
  const stream = doc.context.flateStream(patchedBytes)
  for (const [k, v] of copy.entries()) stream.dict.set(k, v)
  return stream
}

async function loadPdfLib(data: Uint8Array): Promise<PDFDocument> {
  try {
    return await PDFDocument.load(data, { ignoreEncryption: false })
  } catch (error) {
    const msg = error instanceof Error ? error.message : ''
    if (/encrypt/i.test(msg)) throw new PdfEditError('This PDF is protected and cannot be edited.')
    throw new PdfEditError('This PDF could not be opened for editing.')
  }
}

/** Finds all pre-existing editable form fields and content-stream text runs in a PDF. */
export async function inspectPdf(data: Uint8Array, options: InspectPdfOptions = {}): Promise<EditableItem[]> {
  const { existingPdf, open, fontFallback = 'auto' } = options
  const doc = await loadPdfLib(data)
  const { targets } = extractContentTargets(doc)

  let formAnnots: FormAnnot[] = []
  if (existingPdf) {
    formAnnots = await extractFormAnnots(existingPdf)
  } else {
    const openFn = await resolveOpenPdf(open)
    const task = openFn(new Uint8Array(data))
    try {
      formAnnots = await extractFormAnnots(await task.promise)
    } finally {
      await task.destroy()
    }
  }

  const items: EditableItem[] = [
    ...formAnnots.map((a): EditableItem => ({
      id: a.id,
      kind: 'form',
      page: a.page,
      rect: a.rect,
      text: a.text,
      label: a.fieldName,
      multiLine: a.multiLine,
      ...(a.maxLen !== undefined ? { maxLen: a.maxLen } : {}),
      unsupportedChars: () => [],
      fallbackChars: () => [],
    })),
    ...targets.map((t): EditableItem => {
      const allowSpaceGap = t.spaceGap !== null && (t.isArraySlice || t.tjOpEnd !== null)
      const canFallback = fontFallback === 'auto' && t.resources !== null
      return {
        id: t.id,
        kind: 'text',
        page: t.page,
        rect: t.rect,
        text: t.text,
        unsupportedChars: (next) => {
          const nativeMissing = t.codec.unsupported(next, allowSpaceGap)
          if (nativeMissing.length === 0) return []
          return canFallback ? winAnsiUnsupported(next) : nativeMissing
        },
        fallbackChars: (next) => {
          if (!canFallback) return []
          const nativeMissing = t.codec.unsupported(next, allowSpaceGap)
          if (nativeMissing.length === 0) return []
          const hardMissing = new Set(winAnsiUnsupported(next))
          return nativeMissing.filter((c) => !hardMissing.has(c))
        },
      }
    }),
  ]
  return items
}

/**
 * Applies text replacements in place without adding new text objects.
 * Uses the PDF's own font whenever all characters exist in it, and (when `fontFallback` is `'auto'`)
 * falls back to a matching standard Type1 font (Helvetica / Times / Courier) only for edited runs
 * containing glyphs missing from the original font.
 */
export async function applyPdfEdits(
  data: Uint8Array,
  edits: ReadonlyMap<string, string>,
  options: ApplyPdfEditsOptions = {},
): Promise<Uint8Array> {
  if (edits.size === 0) return data
  const { open, fontFallback = 'auto' } = options

  const textEdits = new Map<string, string>()
  const formEdits = new Map<string, string>()
  for (const [id, value] of edits) {
    if (id.startsWith('text:')) textEdits.set(id, value)
    else if (id.startsWith('form:')) formEdits.set(id, value)
  }

  let current: Uint8Array = data

  if (textEdits.size > 0) {
    const doc = await loadPdfLib(current)
    const { streams, targets } = extractContentTargets(doc)
    const byId = new Map(targets.map((t) => [t.id, t]))

    const embeddedByStandard = new Map<StandardFonts, PDFRef>()
    const resourceNamesByDict = new Map<PDFDict, Map<StandardFonts, string>>()

    const getFallbackFontName = async (resources: PDFDict, standardFont: StandardFonts): Promise<string> => {
      const existingFontDict = lookup(doc.context, resources.get(PDFName.of('Font')))
      let dict: PDFDict
      if (existingFontDict instanceof PDFDict) {
        dict = existingFontDict
      } else {
        dict = doc.context.obj({})
        resources.set(PDFName.of('Font'), dict)
      }
      let perDict = resourceNamesByDict.get(dict)
      if (!perDict) {
        perDict = new Map()
        resourceNamesByDict.set(dict, perDict)
      }
      const existing = perDict.get(standardFont)
      if (existing) return existing

      let fontRef = embeddedByStandard.get(standardFont)
      if (!fontRef) {
        const embedded = await doc.embedFont(standardFont)
        fontRef = embedded.ref
        embeddedByStandard.set(standardFont, fontRef)
      }

      let idx = 1
      let candidate = `F_FB${idx}`
      while (dict.has(PDFName.of(candidate))) {
        idx += 1
        candidate = `F_FB${idx}`
      }
      dict.set(PDFName.of(candidate), fontRef)
      perDict.set(standardFont, candidate)
      return candidate
    }

    const editsByStream = new Map<string, { target: TextPatchTarget; nextText: string }[]>()
    for (const [id, nextText] of textEdits) {
      const target = byId.get(id)
      if (!target) throw new PdfEditError('The text to edit could not be found in this PDF.')
      if (nextText === target.text) continue
      const list = editsByStream.get(target.streamKey) ?? []
      list.push({ target, nextText })
      editsByStream.set(target.streamKey, list)
    }

    if (editsByStream.size > 0) {
      const enc = new TextEncoder()
      for (const [streamKey, streamEdits] of editsByStream) {
        const rec = streams.get(streamKey)
        if (!rec) continue
        const patches: { start: number; end: number; bytes: Uint8Array }[] = []
        const tjGroups = new Map<string, { target: TextPatchTarget; nextText: string }[]>()

        for (const item of streamEdits) {
          const { target, nextText } = item
          if (target.opKind === 'TJ' && target.tjArrayStart !== null && target.tjArrayEnd !== null) {
            const groupKey = `${target.tjArrayStart}:${target.opEnd}`
            const group = tjGroups.get(groupKey) ?? []
            group.push(item)
            tjGroups.set(groupKey, group)
            continue
          }

          if (canEncodeNatively(target, nextText)) {
            patches.push(encodeReplacement(target, nextText))
          } else {
            if (fontFallback !== 'auto' || !target.resources) {
              const missing = target.codec.unsupported(nextText, target.spaceGap !== null && target.tjOpEnd !== null)
              throw new PdfEditError(`The font in this text does not include: ${missing.map((c) => `"${c}"`).join(', ')}.`)
            }
            const fbName = await getFallbackFontName(target.resources, target.codec.fallbackFont)
            patches.push({
              start: target.opStart,
              end: target.opEnd,
              bytes: buildFallbackDrawBytes(target, nextText, fbName, true),
            })
          }
        }

        for (const group of tjGroups.values()) {
          const needsFallback = group.some(({ target, nextText }) => !canEncodeNatively(target, nextText))
          if (!needsFallback) {
            for (const { target, nextText } of group) {
              patches.push(encodeReplacement(target, nextText))
            }
            continue
          }

          const sorted = [...group].sort((a, b) => a.target.replaceStart - b.target.replaceStart)
          const first = sorted[0]?.target
          if (!first || first.tjArrayStart === null || first.tjArrayEnd === null) continue
          const arrInteriorStart = first.tjArrayStart + 1
          const arrInteriorEnd = first.tjArrayEnd - 1

          const outChunks: Uint8Array[] = []
          let arrayChunks: Uint8Array[] = []
          const flushArraySlice = () => {
            if (arrayChunks.length === 0) return
            const trimmed = trimAsciiWhite(concatBytes(arrayChunks))
            arrayChunks = []
            if (trimmed.length === 0) return
            if (outChunks.length > 0) outChunks.push(enc.encode(' '))
            outChunks.push(enc.encode('['), trimmed, enc.encode('] TJ'))
          }

          let cursor = arrInteriorStart
          for (const { target, nextText } of sorted) {
            if (target.replaceStart > cursor) {
              arrayChunks.push(rec.rawBytes.subarray(cursor, target.replaceStart))
            }
            if (canEncodeNatively(target, nextText)) {
              arrayChunks.push(encodeReplacement(target, nextText).bytes)
            } else {
              if (fontFallback !== 'auto' || !target.resources) {
                const missing = target.codec.unsupported(nextText, target.spaceGap !== null)
                throw new PdfEditError(`The font in this text does not include: ${missing.map((c) => `"${c}"`).join(', ')}.`)
              }
              flushArraySlice()
              const fbName = await getFallbackFontName(target.resources, target.codec.fallbackFont)
              if (outChunks.length > 0) outChunks.push(enc.encode(' '))
              outChunks.push(buildFallbackDrawBytes(target, nextText, fbName, false))
            }
            cursor = target.replaceEnd
          }
          if (cursor < arrInteriorEnd) {
            arrayChunks.push(rec.rawBytes.subarray(cursor, arrInteriorEnd))
          }
          flushArraySlice()

          patches.push({
            start: first.tjArrayStart,
            end: first.opEnd,
            bytes: concatBytes(outChunks),
          })
        }

        const patched = spliceBytes(rec.rawBytes, patches)
        const nextStream = rebuildStream(doc, rec.stream, patched)
        if (rec.ref) {
          doc.context.assign(rec.ref, nextStream)
        } else if (rec.directPage) {
          const { pageNode, arrayIndex } = rec.directPage
          if (arrayIndex === null) {
            pageNode.set(PDFName.of('Contents'), nextStream)
          } else {
            const arr = lookup(doc.context, pageNode.get(PDFName.of('Contents')))
            if (arr instanceof PDFArray) arr.set(arrayIndex, nextStream)
          }
        }
      }
      current = new Uint8Array(await doc.save({ useObjectStreams: false }))
    }
  }

  if (formEdits.size > 0) {
    const openFn = await resolveOpenPdf(open)
    const task = openFn(new Uint8Array(current))
    try {
      const pdf = await task.promise
      const annots = await extractFormAnnots(pdf)
      const byId = new Map(annots.map((a) => [a.id, a]))
      let changed = 0
      for (const [id, nextText] of formEdits) {
        const annot = byId.get(id)
        if (!annot) throw new PdfEditError('The form field to edit could not be found in this PDF.')
        if (nextText === annot.text) continue
        pdf.annotationStorage.setValue(annot.annotId, { value: nextText })
        changed += 1
      }
      if (changed > 0) current = new Uint8Array(await pdf.saveDocument())
    } finally {
      await task.destroy()
    }
  }

  return current
}
