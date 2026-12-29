import {
  decodePDFRawStream,
  PDFArray,
  PDFDict,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFStream,
  StandardFonts,
  type PDFContext,
} from 'pdf-lib'

export interface EncodedPart {
  kind: 'bytes' | 'gap'
  bytes?: Uint8Array
  gap?: number
}

export interface FontCodec {
  /** Byte length of each character code (1 for simple fonts, 1 or 2 for composite fonts). */
  codeBytes: 1 | 2
  /** Prefer <HEX> strings when writing back (always true for 2-byte / composite fonts). */
  preferHex: boolean
  /** True when the font has a direct glyph for ASCII space (0x20 / ' '). */
  hasSpaceGlyph: boolean
  /** Ascent and descent in 1/1000 text-space units. */
  ascent: number
  descent: number
  /** Closest PDF standard font to fall back to when an edit introduces characters missing from this font. */
  fallbackFont: StandardFonts
  /** Decodes raw PDF string bytes into Unicode text and the sequence of character codes. */
  decode: (bytes: Uint8Array) => { text: string; codes: number[] }
  /** Glyph advance width in 1/1000 text-space units. */
  widthOf: (code: number) => number
  /** Characters in `next` that cannot be encoded without changing the font. */
  unsupported: (next: string, allowSpaceGap: boolean) => string[]
  /** Encodes `next` into raw PDF string bytes (or string + TJ space gaps when `spaceGap` is given). */
  encode: (next: string, spaceGap: number | null) => EncodedPart[] | null
}

/** CP1252 / WinAnsi differences above 0x7F. Everything else in 0x20..0xFF matches Latin-1. */
const WIN_ANSI_HIGH: Readonly<Record<number, number>> = {
  0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x0192, 0x84: 0x201e, 0x85: 0x2026, 0x86: 0x2020, 0x87: 0x2021,
  0x88: 0x02c6, 0x89: 0x2030, 0x8a: 0x0160, 0x8b: 0x2039, 0x8c: 0x0152, 0x8e: 0x017d, 0x91: 0x2018,
  0x92: 0x2019, 0x93: 0x201c, 0x94: 0x201d, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014, 0x98: 0x02dc,
  0x99: 0x2122, 0x9a: 0x0161, 0x9b: 0x203a, 0x9c: 0x0153, 0x9e: 0x017e, 0x9f: 0x0178,
}

/** MacRoman 0x80..0xFF code points. */
const MAC_ROMAN_HIGH = [
  0x00c4, 0x00c5, 0x00c7, 0x00c9, 0x00d1, 0x00d6, 0x00dc, 0x00e1, 0x00e0, 0x00e2, 0x00e4, 0x00e3, 0x00e5, 0x00e7, 0x00e9, 0x00e8,
  0x00ea, 0x00eb, 0x00ed, 0x00ec, 0x00ee, 0x00ef, 0x00f1, 0x00f3, 0x00f2, 0x00f4, 0x00f6, 0x00f5, 0x00fa, 0x00f9, 0x00fb, 0x00fc,
  0x2020, 0x00b0, 0x00a2, 0x00a3, 0x00a7, 0x2022, 0x00b6, 0x00df, 0x00ae, 0x00a9, 0x2122, 0x00b4, 0x00a8, 0x2260, 0x00c6, 0x00d8,
  0x221e, 0x00b1, 0x2264, 0x2265, 0x00a5, 0x00b5, 0x2202, 0x2211, 0x220f, 0x03c0, 0x222b, 0x00aa, 0x00ba, 0x03a9, 0x00e6, 0x00f8,
  0x00bf, 0x00a1, 0x00ac, 0x221a, 0x0192, 0x2248, 0x2206, 0x00ab, 0x00bb, 0x2026, 0x00a0, 0x00c0, 0x00c3, 0x00d5, 0x0152, 0x0153,
  0x2013, 0x2014, 0x201c, 0x201d, 0x2018, 0x2019, 0x00f7, 0x25ca, 0x00ff, 0x0178, 0x2044, 0x20ac, 0x2039, 0x203a, 0xfb01, 0xfb02,
  0x2021, 0x00b7, 0x201a, 0x201e, 0x2030, 0x00c2, 0x00ca, 0x00c1, 0x00cb, 0x00c8, 0x00cd, 0x00ce, 0x00cf, 0x00cc, 0x00d3, 0x00d4,
  0xf8ff, 0x00d2, 0x00da, 0x00db, 0x00d9, 0x0131, 0x02c6, 0x02dc, 0x00af, 0x02d8, 0x02d9, 0x02da, 0x00b8, 0x02dd, 0x02db, 0x02c7,
] as const

/** Adobe StandardEncoding entries that differ from ASCII or live above 0x7F. */
const STANDARD_EXTRAS: Readonly<Record<number, string>> = {
  0x27: '\u2019', 0x60: '\u2018', 0xa1: '\u00a1', 0xa2: '\u00a2', 0xa3: '\u00a3', 0xa4: '\u2044', 0xa5: '\u00a5', 0xa6: '\u0192',
  0xa7: '\u00a7', 0xa8: '\u00a4', 0xa9: '\u0027', 0xaa: '\u201c', 0xab: '\u00ab', 0xac: '\u2039', 0xad: '\u203a', 0xae: 'fi',
  0xaf: 'fl', 0xb1: '\u2013', 0xb2: '\u2020', 0xb3: '\u2021', 0xb4: '\u00b7', 0xb6: '\u00b6', 0xb7: '\u2022', 0xb8: '\u201a',
  0xb9: '\u201e', 0xba: '\u201d', 0xbb: '\u00bb', 0xbc: '\u2026', 0xbd: '\u2030', 0xbf: '\u00bf', 0xc1: '\u0060', 0xc2: '\u00b4',
  0xc3: '\u02c6', 0xc4: '\u02dc', 0xc5: '\u00af', 0xc6: '\u02d8', 0xc7: '\u02d9', 0xc8: '\u00a8', 0xca: '\u02da', 0xcb: '\u00b8',
  0xcd: '\u02dd', 0xce: '\u02db', 0xcf: '\u02c7', 0xd0: '\u2014', 0xe1: '\u00c6', 0xe3: '\u00aa', 0xe8: '\u0141', 0xe9: '\u00d8',
  0xea: '\u0152', 0xeb: '\u00ba', 0xf1: '\u00e6', 0xf5: '\u0131', 0xf8: '\u0142', 0xf9: '\u00f8', 0xfa: '\u0153', 0xfb: '\u00df',
}

/** Common Adobe Glyph List names used in PDF /Encoding /Differences arrays. */
const GLYPH_NAMES: Readonly<Record<string, string>> = {
  space: ' ', nbspace: '\u00a0', exclam: '!', quotedbl: '"', numbersign: '#', dollar: '$', percent: '%', ampersand: '&',
  quotesingle: "'", parenleft: '(', parenright: ')', asterisk: '*', plus: '+', comma: ',', hyphen: '-', minus: '\u2212',
  period: '.', slash: '/', zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8',
  nine: '9', colon: ':', semicolon: ';', less: '<', equal: '=', greater: '>', question: '?', at: '@', bracketleft: '[',
  backslash: '\\', bracketright: ']', asciicircum: '^', underscore: '_', grave: '`', braceleft: '{', bar: '|', braceright: '}',
  asciitilde: '~', exclamdown: '\u00a1', cent: '\u00a2', sterling: '\u00a3', currency: '\u00a4', yen: '\u00a5', brokenbar: '\u00a6',
  section: '\u00a7', dieresis: '\u00a8', copyright: '\u00a9', ordfeminine: '\u00aa', guillemotleft: '\u00ab', logicalnot: '\u00ac',
  registered: '\u00ae', macron: '\u00af', degree: '\u00b0', plusminus: '\u00b1', twosuperior: '\u00b2', threesuperior: '\u00b3',
  acute: '\u00b4', mu: '\u00b5', paragraph: '\u00b6', periodcentered: '\u00b7', cedilla: '\u00b8', onesuperior: '\u00b9',
  ordmasculine: '\u00ba', guillemotright: '\u00bb', onequarter: '\u00bc', onehalf: '\u00bd', threequarters: '\u00be',
  questiondown: '\u00bf', Agrave: '\u00c0', Aacute: '\u00c1', Acircumflex: '\u00c2', Atilde: '\u00c3', Adieresis: '\u00c4',
  Aring: '\u00c5', AE: '\u00c6', Ccedilla: '\u00c7', Egrave: '\u00c8', Eacute: '\u00c9', Ecircumflex: '\u00ca', Edieresis: '\u00cb',
  Igrave: '\u00cc', Iacute: '\u00cd', Icircumflex: '\u00ce', Idieresis: '\u00cf', Eth: '\u00d0', Ntilde: '\u00d1', Ograve: '\u00d2',
  Oacute: '\u00d3', Ocircumflex: '\u00d4', Otilde: '\u00d5', Odieresis: '\u00d6', multiply: '\u00d7', Oslash: '\u00d8',
  Ugrave: '\u00d9', Uacute: '\u00da', Ucircumflex: '\u00db', Udieresis: '\u00dc', Yacute: '\u00dd', Thorn: '\u00de',
  germandbls: '\u00df', agrave: '\u00e0', aacute: '\u00e1', acircumflex: '\u00e2', atilde: '\u00e3', adieresis: '\u00e4',
  aring: '\u00e5', ae: '\u00e6', ccedilla: '\u00e7', egrave: '\u00e8', eacute: '\u00e9', ecircumflex: '\u00ea', edieresis: '\u00eb',
  igrave: '\u00ec', iacute: '\u00ed', icircumflex: '\u00ee', idieresis: '\u00ef', eth: '\u00f0', ntilde: '\u00f1', ograve: '\u00f2',
  oacute: '\u00f3', ocircumflex: '\u00f4', otilde: '\u00f5', odieresis: '\u00f6', divide: '\u00f7', oslash: '\u00f8',
  ugrave: '\u00f9', uacute: '\u00fa', ucircumflex: '\u00fb', udieresis: '\u00fc', yacute: '\u00fd', thorn: '\u00fe',
  ydieresis: '\u00ff', Euro: '\u20ac', endash: '\u2013', emdash: '\u2014', quoteleft: '\u2018', quoteright: '\u2019',
  quotesinglbase: '\u201a', quotedblleft: '\u201c', quotedblright: '\u201d', quotedblbase: '\u201e', bullet: '\u2022',
  ellipsis: '\u2026', perthousand: '\u2030', guilsinglleft: '\u2039', guilsinglright: '\u203a', fraction: '\u2044',
  dagger: '\u2020', daggerdbl: '\u2021', trademark: '\u2122', OE: '\u0152', oe: '\u0153', Scaron: '\u0160', scaron: '\u0161',
  Ydieresis: '\u0178', Zcaron: '\u017d', zcaron: '\u017e', fi: 'fi', fl: 'fl', ff: 'ff', ffi: 'ffi', ffl: 'ffl',
}

function glyphNameToUnicode(name: string): string | null {
  const clean = name.startsWith('/') ? name.slice(1) : name
  if (clean.length === 1) return clean
  const direct = GLYPH_NAMES[clean]
  if (direct !== undefined) return direct
  const uni = /^uni([0-9A-Fa-f]{4}(?:[0-9A-Fa-f]{4})*)$/.exec(clean)
  if (uni?.[1]) {
    let out = ''
    for (let i = 0; i < uni[1].length; i += 4) out += String.fromCharCode(parseInt(uni[1].slice(i, i + 4), 16))
    return out
  }
  const uHex = /^u([0-9A-Fa-f]{4,6})$/.exec(clean)
  if (uHex?.[1]) {
    const cp = parseInt(uHex[1], 16)
    if (cp <= 0x10ffff) return String.fromCodePoint(cp)
  }
  const base = clean.split('.')[0]
  if (base && base !== clean) return glyphNameToUnicode(base)
  return null
}

function baseEncodingMap(name: string | null): Map<number, string> {
  const map = new Map<number, string>()
  if (name === 'MacRomanEncoding') {
    for (let c = 0x20; c <= 0x7e; c++) map.set(c, String.fromCharCode(c))
    for (let i = 0; i < MAC_ROMAN_HIGH.length; i++) {
      const cp = MAC_ROMAN_HIGH[i]
      if (cp !== undefined) map.set(0x80 + i, String.fromCharCode(cp))
    }
    return map
  }
  if (name === 'StandardEncoding') {
    for (let c = 0x20; c <= 0x7e; c++) map.set(c, STANDARD_EXTRAS[c] ?? String.fromCharCode(c))
    for (const [k, v] of Object.entries(STANDARD_EXTRAS)) map.set(Number(k), v)
    return map
  }
  // WinAnsiEncoding (and default for simple fonts).
  for (let c = 0x20; c <= 0x7e; c++) map.set(c, String.fromCharCode(c))
  for (let c = 0x80; c <= 0xff; c++) {
    const cp = WIN_ANSI_HIGH[c] ?? c
    if (cp !== 0x81 && cp !== 0x8d && cp !== 0x8f && cp !== 0x90 && cp !== 0x9d) map.set(c, String.fromCharCode(cp))
  }
  return map
}

function hexToUtf16(hex: string): string {
  const clean = hex.length % 2 === 1 ? `${hex}0` : hex
  if (clean.length === 2) return String.fromCharCode(parseInt(clean, 16))
  let out = ''
  for (let i = 0; i + 4 <= clean.length; i += 4) out += String.fromCharCode(parseInt(clean.slice(i, i + 4), 16))
  return out
}

function incrementHex(hex: string, delta: number): string {
  if (delta === 0) return hex
  const tail = hex.slice(-4)
  const head = hex.slice(0, -4)
  const next = (parseInt(tail, 16) + delta) & 0xffff
  return head + next.toString(16).padStart(tail.length, '0')
}

export interface ParsedCMap {
  codeBytes: 1 | 2
  toUnicode: Map<number, string>
}

export function parseToUnicodeCMap(source: string): ParsedCMap {
  const toUnicode = new Map<number, string>()
  let codeBytes: 1 | 2 = 1

  for (const block of source.matchAll(/begincodespacerange([\s\S]*?)endcodespacerange/g)) {
    const body = block[1] ?? ''
    for (const pair of body.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const len = Math.ceil((pair[1]?.length ?? 2) / 2)
      if (len >= 2) codeBytes = 2
    }
  }

  for (const block of source.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    const body = block[1] ?? ''
    for (const entry of body.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const srcHex = entry[1]
      const dstHex = entry[2]
      if (!srcHex || !dstHex) continue
      if (srcHex.length > 2) codeBytes = 2
      toUnicode.set(parseInt(srcHex, 16), hexToUtf16(dstHex))
    }
  }

  for (const block of source.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    const body = block[1] ?? ''
    for (const entry of body.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f]+)>|\[([^\]]*)\])/g)) {
      const startHex = entry[1]
      const endHex = entry[2]
      if (!startHex || !endHex) continue
      if (startHex.length > 2 || endHex.length > 2) codeBytes = 2
      const start = parseInt(startHex, 16)
      const end = parseInt(endHex, 16)
      if (end < start || end - start > 65536) continue
      if (entry[3] !== undefined) {
        for (let c = start; c <= end; c++) toUnicode.set(c, hexToUtf16(incrementHex(entry[3], c - start)))
      } else if (entry[4] !== undefined) {
        const list = [...entry[4].matchAll(/<([0-9A-Fa-f]+)>/g)].map((m) => m[1] ?? '')
        for (let i = 0; i < list.length && start + i <= end; i++) {
          const dst = list[i]
          if (dst) toUnicode.set(start + i, hexToUtf16(dst))
        }
      }
    }
  }

  return { codeBytes, toUnicode }
}

function lookup(context: PDFContext, obj: unknown): unknown {
  return obj instanceof PDFRef ? context.lookup(obj) : obj
}

function numOf(context: PDFContext, obj: unknown): number | null {
  const value = lookup(context, obj)
  return value instanceof PDFNumber ? value.asNumber() : null
}

function nameOf(context: PDFContext, obj: unknown): string | null {
  const value = lookup(context, obj)
  return value instanceof PDFName ? value.decodeText() : null
}

function readStreamText(context: PDFContext, obj: unknown): string | null {
  const stream = lookup(context, obj)
  if (!(stream instanceof PDFStream)) return null
  try {
    const bytes = stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : stream.getContents()
    return new TextDecoder('latin1').decode(bytes)
  } catch {
    return null
  }
}

function readSimpleWidths(context: PDFContext, font: PDFDict): { widths: Map<number, number>; firstChar: number | null; lastChar: number | null } {
  const widths = new Map<number, number>()
  const firstChar = numOf(context, font.get(PDFName.of('FirstChar')))
  const lastChar = numOf(context, font.get(PDFName.of('LastChar')))
  const arr = lookup(context, font.get(PDFName.of('Widths')))
  if (firstChar !== null && arr instanceof PDFArray) {
    for (let i = 0; i < arr.size(); i++) {
      const w = numOf(context, arr.get(i))
      if (w !== null) widths.set(firstChar + i, w)
    }
  }
  return { widths, firstChar, lastChar }
}

function readCidWidths(context: PDFContext, cidFont: PDFDict): { widths: Map<number, number>; defaultWidth: number } {
  const widths = new Map<number, number>()
  const defaultWidth = numOf(context, cidFont.get(PDFName.of('DW'))) ?? 1000
  const arr = lookup(context, cidFont.get(PDFName.of('W')))
  if (!(arr instanceof PDFArray)) return { widths, defaultWidth }
  let i = 0
  while (i < arr.size()) {
    const start = numOf(context, arr.get(i))
    const next = lookup(context, arr.get(i + 1))
    if (start === null) {
      i += 1
      continue
    }
    if (next instanceof PDFArray) {
      for (let j = 0; j < next.size(); j++) {
        const w = numOf(context, next.get(j))
        if (w !== null) widths.set(start + j, w)
      }
      i += 2
    } else if (next instanceof PDFNumber) {
      const end = next.asNumber()
      const w = numOf(context, arr.get(i + 2))
      if (w !== null && end >= start && end - start <= 65536) {
        for (let c = start; c <= end; c++) widths.set(c, w)
      }
      i += 3
    } else {
      i += 1
    }
  }
  return { widths, defaultWidth }
}

/** Picks the closest standard Type1 font (Helvetica, Times, Courier + Bold/Italic) to an existing PDF font. */
export function pickFallbackFont(font: PDFDict, descriptor: PDFDict | null, context: PDFContext): StandardFonts {
  const rawName = nameOf(context, font.get(PDFName.of('BaseFont'))) ?? nameOf(context, descriptor?.get(PDFName.of('FontName'))) ?? ''
  const baseName = rawName.replace(/^[A-Z]{6}\+/, '')
  const flags = numOf(context, descriptor?.get(PDFName.of('Flags'))) ?? 0
  const weight = numOf(context, descriptor?.get(PDFName.of('FontWeight'))) ?? 0
  const italicAngle = numOf(context, descriptor?.get(PDFName.of('ItalicAngle'))) ?? 0

  const isMono = (flags & 1) !== 0 || /mono|courier|consolas|menlo|fixed|code|inconsolata/i.test(baseName)
  const isSerif = !isMono && ((flags & 2) !== 0 || /times|serif|georgia|garamond|cambria|palatino|minion|baskerville|merriweather|book/i.test(baseName))
  const isBold = (flags & (1 << 18)) !== 0 || weight >= 600 || /bold|black|heavy|semibold|demibold|extrabold|\bbd\b/i.test(baseName)
  const isItalic = (flags & (1 << 6)) !== 0 || italicAngle < -1 || /italic|oblique|slant/i.test(baseName)

  if (isMono) {
    if (isBold && isItalic) return StandardFonts.CourierBoldOblique
    if (isBold) return StandardFonts.CourierBold
    if (isItalic) return StandardFonts.CourierOblique
    return StandardFonts.Courier
  }
  if (isSerif) {
    if (isBold && isItalic) return StandardFonts.TimesRomanBoldItalic
    if (isBold) return StandardFonts.TimesRomanBold
    if (isItalic) return StandardFonts.TimesRomanItalic
    return StandardFonts.TimesRoman
  }
  if (isBold && isItalic) return StandardFonts.HelveticaBoldOblique
  if (isBold) return StandardFonts.HelveticaBold
  if (isItalic) return StandardFonts.HelveticaOblique
  return StandardFonts.Helvetica
}

const WIN_ANSI_ENCODE_MAP = (() => {
  const reverse = new Map<string, number>()
  for (const [code, ch] of baseEncodingMap('WinAnsiEncoding')) {
    if (!reverse.has(ch)) reverse.set(ch, code)
  }
  return reverse
})()

/** Returns characters in `text` that cannot be encoded in WinAnsi (CP1252) standard PDF fonts. */
export function winAnsiUnsupported(text: string): string[] {
  const missing: string[] = []
  const seen = new Set<string>()
  for (const ch of Array.from(text)) {
    if (!WIN_ANSI_ENCODE_MAP.has(ch) && !seen.has(ch)) {
      seen.add(ch)
      missing.push(ch)
    }
  }
  return missing
}

/** Encodes `text` into WinAnsi (CP1252) bytes for a standard Type1 fallback font, or null if any character is unsupported. */
export function encodeWinAnsi(text: string): Uint8Array | null {
  const chars = Array.from(text)
  const out = new Uint8Array(chars.length)
  for (let i = 0; i < chars.length; i++) {
    const code = WIN_ANSI_ENCODE_MAP.get(chars[i] ?? '')
    if (code === undefined) return null
    out[i] = code
  }
  return out
}

/** Builds a codec for an existing PDF font dictionary. */
export function buildFontCodec(font: PDFDict, context: PDFContext): FontCodec {
  const subtype = nameOf(context, font.get(PDFName.of('Subtype')))
  const isType0 = subtype === 'Type0'
  const toUnicodeSource = readStreamText(context, font.get(PDFName.of('ToUnicode')))
  const cmap = toUnicodeSource ? parseToUnicodeCMap(toUnicodeSource) : null

  let descriptor: PDFDict | null = null
  let widths = new Map<number, number>()
  let defaultWidth = 550
  let firstChar: number | null = null
  let lastChar: number | null = null

  if (isType0) {
    const descendants = lookup(context, font.get(PDFName.of('DescendantFonts')))
    const first = descendants instanceof PDFArray ? lookup(context, descendants.get(0)) : null
    if (first instanceof PDFDict) {
      const cid = readCidWidths(context, first)
      widths = cid.widths
      defaultWidth = cid.defaultWidth
      const fd = lookup(context, first.get(PDFName.of('FontDescriptor')))
      if (fd instanceof PDFDict) descriptor = fd
    }
  } else {
    const simple = readSimpleWidths(context, font)
    widths = simple.widths
    firstChar = simple.firstChar
    lastChar = simple.lastChar
    const fd = lookup(context, font.get(PDFName.of('FontDescriptor')))
    if (fd instanceof PDFDict) {
      descriptor = fd
      defaultWidth = numOf(context, fd.get(PDFName.of('MissingWidth'))) ?? 550
    }
  }

  const embedded =
    descriptor !== null &&
    (descriptor.has(PDFName.of('FontFile')) || descriptor.has(PDFName.of('FontFile2')) || descriptor.has(PDFName.of('FontFile3')))
  const ascent = numOf(context, descriptor?.get(PDFName.of('Ascent'))) ?? 850
  const descent = numOf(context, descriptor?.get(PDFName.of('Descent'))) ?? -200
  const fallbackFont = pickFallbackFont(font, descriptor, context)

  let codeBytes: 1 | 2 = isType0 ? 2 : 1
  if (cmap) codeBytes = isType0 ? 2 : cmap.codeBytes
  const encodingObj = lookup(context, font.get(PDFName.of('Encoding')))
  const encodingName = encodingObj instanceof PDFName ? encodingObj.decodeText() : null
  if (isType0 && encodingName !== 'Identity-H' && encodingName !== 'Identity-V' && cmap) {
    codeBytes = cmap.codeBytes
  }

  const toUnicode = new Map<number, string>()
  if (cmap && cmap.toUnicode.size > 0) {
    for (const [code, text] of cmap.toUnicode) toUnicode.set(code, text)
  }

  if (!isType0 && toUnicode.size === 0) {
    const baseName =
      encodingObj instanceof PDFDict ? nameOf(context, encodingObj.get(PDFName.of('BaseEncoding'))) : encodingName
    const encMap = baseEncodingMap(baseName)
    if (encodingObj instanceof PDFDict) {
      const diffs = lookup(context, encodingObj.get(PDFName.of('Differences')))
      if (diffs instanceof PDFArray) {
        let code = 0
        for (let i = 0; i < diffs.size(); i++) {
          const item = lookup(context, diffs.get(i))
          if (item instanceof PDFNumber) {
            code = item.asNumber()
          } else if (item instanceof PDFName) {
            const mapped = glyphNameToUnicode(item.decodeText())
            if (mapped !== null) encMap.set(code, mapped)
            code += 1
          }
        }
      }
    }
    for (const [code, text] of encMap) {
      if (embedded && firstChar !== null && lastChar !== null) {
        const w = widths.get(code)
        if (code < firstChar || code > lastChar || (w !== undefined && w <= 0 && text !== ' ')) continue
      }
      toUnicode.set(code, text)
    }
  }

  const fromUnicode = new Map<string, number>()
  for (const [code, text] of toUnicode) {
    if (text.length > 0 && !fromUnicode.has(text)) fromUnicode.set(text, code)
  }
  const hasSpaceGlyph = fromUnicode.has(' ')
  const preferHex = isType0 || codeBytes === 2

  const encodeSegment = (text: string, allowSpaceGap: boolean): { codes: (number | 'gap')[]; missing: string[] } => {
    const codes: (number | 'gap')[] = []
    const missing: string[] = []
    const seenMissing = new Set<string>()
    const chars = Array.from(text)
    let i = 0
    while (i < chars.length) {
      const ch = chars[i] ?? ''
      if (ch === ' ' && !hasSpaceGlyph && allowSpaceGap) {
        codes.push('gap')
        i += 1
        continue
      }
      const single = fromUnicode.get(ch)
      if (single !== undefined) {
        codes.push(single)
        i += 1
        continue
      }
      const pair = i + 1 < chars.length ? ch + (chars[i + 1] ?? '') : ''
      const lig = pair ? fromUnicode.get(pair) : undefined
      if (lig !== undefined) {
        codes.push(lig)
        i += 2
        continue
      }
      if (!seenMissing.has(ch)) {
        seenMissing.add(ch)
        missing.push(ch)
      }
      i += 1
    }
    return { codes, missing }
  }

  const codesToBytes = (codes: number[]): Uint8Array => {
    const out = new Uint8Array(codes.length * codeBytes)
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i] ?? 0
      if (codeBytes === 2) {
        out[i * 2] = (c >> 8) & 0xff
        out[i * 2 + 1] = c & 0xff
      } else {
        out[i] = c & 0xff
      }
    }
    return out
  }

  return {
    codeBytes,
    preferHex,
    hasSpaceGlyph,
    ascent: ascent > 0 ? ascent : 850,
    descent: descent < 0 ? descent : -200,
    fallbackFont,
    decode: (bytes) => {
      const codes: number[] = []
      let text = ''
      if (codeBytes === 2) {
        for (let i = 0; i + 1 < bytes.length; i += 2) {
          const code = ((bytes[i] ?? 0) << 8) | (bytes[i + 1] ?? 0)
          codes.push(code)
          text += toUnicode.get(code) ?? ''
        }
      } else {
        for (let i = 0; i < bytes.length; i++) {
          const code = bytes[i] ?? 0
          codes.push(code)
          text += toUnicode.get(code) ?? (code >= 0x20 && code <= 0x7e ? String.fromCharCode(code) : '')
        }
      }
      return { text, codes }
    },
    widthOf: (code) => widths.get(code) ?? defaultWidth,
    unsupported: (next, allowSpaceGap) => encodeSegment(next, allowSpaceGap).missing,
    encode: (next, spaceGap) => {
      const allowGap = spaceGap !== null
      const { codes, missing } = encodeSegment(next, allowGap)
      if (missing.length > 0) return null
      const parts: EncodedPart[] = []
      let chunk: number[] = []
      const flush = () => {
        if (chunk.length > 0) {
          parts.push({ kind: 'bytes', bytes: codesToBytes(chunk) })
          chunk = []
        }
      }
      for (const item of codes) {
        if (item === 'gap') {
          flush()
          parts.push({ kind: 'gap', gap: spaceGap ?? -250 })
        } else {
          chunk.push(item)
        }
      }
      flush()
      return parts
    },
  }
}

/** Encodes raw bytes as a PDF literal string `(...)` or hex string `<...>`. */
export function formatPdfString(bytes: Uint8Array, preferHex: boolean): Uint8Array {
  const needsHex = preferHex || bytes.some((b) => b < 0x20 || b > 0x7e)
  if (needsHex) {
    let hex = '<'
    for (const b of bytes) hex += b.toString(16).toUpperCase().padStart(2, '0')
    hex += '>'
    return new TextEncoder().encode(hex)
  }
  const out: number[] = [0x28] // '('
  for (const b of bytes) {
    if (b === 0x28 || b === 0x29 || b === 0x5c) out.push(0x5c)
    out.push(b)
  }
  out.push(0x29) // ')'
  return new Uint8Array(out)
}
