import assert from 'node:assert/strict'
import test from 'node:test'
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, PDFStream, StandardFonts } from 'pdf-lib'
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs'

import { applyPdfEdits, inspectPdf, PdfEditError, type OpenPdfFn } from '../src/pdfEdit.js'

GlobalWorkerOptions.workerSrc = import.meta.resolve('pdfjs-dist/legacy/build/pdf.worker.min.mjs')

const openInNode: OpenPdfFn = (data) => getDocument({ data, useWorkerFetch: false, enableXfa: false })

async function extractText(bytes: Uint8Array): Promise<string[]> {
  const task = openInNode(new Uint8Array(bytes))
  try {
    const pdf = await task.promise
    const out: string[] = []
    for (let n = 1; n <= pdf.numPages; n++) {
      const { items } = await (await pdf.getPage(n)).getTextContent()
      out.push(items.flatMap((i) => ('str' in i ? [i.str] : [])).join(' '))
    }
    return out
  } finally {
    await task.destroy()
  }
}

function pageFontKeys(doc: PDFDocument, pageIndex = 0): string[] {
  const page = doc.getPages()[pageIndex]
  if (!page) return []
  const res = doc.context.lookup(page.node.get(PDFName.of('Resources')))
  if (!(res instanceof PDFDict)) return []
  const fonts = doc.context.lookup(res.get(PDFName.of('Font')))
  if (!(fonts instanceof PDFDict)) return []
  return fonts.entries().map(([k]) => k.decodeText()).sort()
}

function pageStreamText(doc: PDFDocument, pageIndex = 0): string {
  const page = doc.getPages()[pageIndex]
  if (!page) return ''
  const entry = doc.context.lookup(page.node.get(PDFName.of('Contents')))
  const readOne = (s: PDFStream) =>
    new TextDecoder('latin1').decode(s instanceof PDFRawStream ? decodePDFRawStream(s).decode() : s.getContents())
  if (entry instanceof PDFStream) return readOne(entry)
  if (entry instanceof PDFArray) {
    let out = ''
    for (let i = 0; i < entry.size(); i++) {
      const item = doc.context.lookup(entry.get(i))
      if (item instanceof PDFStream) out += `${readOne(item)}\n`
    }
    return out
  }
  return ''
}

test('edits regular page text in place without adding fonts or text objects', async () => {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const page = doc.addPage([400, 300])
  page.drawText('Date: 2026-12-01', { x: 40, y: 240, size: 12, font })
  page.drawText('Total: 45.50 EUR', { x: 40, y: 210, size: 12, font })
  const original = new Uint8Array(await doc.save({ useObjectStreams: false }))

  const beforeDoc = await PDFDocument.load(original)
  const beforeFonts = pageFontKeys(beforeDoc)
  const beforeBtCount = (pageStreamText(beforeDoc).match(/\bBT\b/g) ?? []).length

  const items = await inspectPdf(original, { open: openInNode })
  const total = items.find((i) => i.kind === 'text' && i.text.includes('45.50'))
  assert.ok(total)

  assert.deepEqual(total.unsupportedChars('Total: 48.00 EUR'), [])
  const edited = await applyPdfEdits(original, new Map([[total.id, 'Total: 48.00 EUR']]), { open: openInNode })

  const [text] = await extractText(edited)
  assert.ok(text?.includes('Date: 2026-12-01'))
  assert.ok(text?.includes('Total: 48.00 EUR'))
  assert.ok(!text?.includes('45.50'))

  const afterDoc = await PDFDocument.load(edited)
  assert.deepEqual(pageFontKeys(afterDoc), beforeFonts)
  assert.equal((pageStreamText(afterDoc).match(/\bBT\b/g) ?? []).length, beforeBtCount)
})

test('splits TJ column jumps into separate editable segments and preserves untouched columns', async () => {
  const doc = await PDFDocument.create()
  const page = doc.addPage([500, 300])
  const fontRef = doc.context.register(
    doc.context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' }),
  )
  page.node.set(PDFName.of('Resources'), doc.context.obj({ Font: { F1: fontRef } }))
  const stream = doc.context.flateStream('BT /F1 12 Tf 1 0 0 1 40 200 Tm [(In) -15 (voice) -250 (One) -4000 (45.50)] TJ ET')
  page.node.set(PDFName.of('Contents'), doc.context.register(stream))
  const original = new Uint8Array(await doc.save({ useObjectStreams: false }))

  const items = await inspectPdf(original, { open: openInNode })
  assert.deepEqual(items.map((i) => i.text), ['Invoice One', '45.50'])

  const amount = items[1]
  assert.ok(amount)
  const edited = await applyPdfEdits(original, new Map([[amount.id, '49.00']]), { open: openInNode })

  const afterStream = pageStreamText(await PDFDocument.load(edited))
  assert.ok(afterStream.includes('-4000'))
  assert.ok(afterStream.includes('(49.00)'))
  const [text] = await extractText(edited)
  assert.ok(text?.includes('Invoice'))
  assert.ok(text?.includes('One'))
  assert.ok(text?.includes('49.00'))
  assert.ok(!text?.includes('45.50'))
})

test('subsetted Type0 font supports auto fallback and strict fontFallback: none mode', async () => {
  const doc = await PDFDocument.create()
  const page = doc.addPage([400, 300])
  const cmap = [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin begincmap',
    '1 begincodespacerange <0000> <FFFF> endcodespacerange',
    '7 beginbfchar',
    '<0001> <0030>', // 0
    '<0002> <0031>', // 1
    '<0003> <0032>', // 2
    '<0004> <0034>', // 4
    '<0005> <0035>', // 5
    '<0006> <002E>', // .
    '<0007> <0020>', // space
    'endbfchar',
    'endcmap end end',
  ].join('\n')
  const toUnicodeRef = doc.context.register(doc.context.flateStream(cmap))
  const cidFontRef = doc.context.register(
    doc.context.obj({
      Type: 'Font',
      Subtype: 'CIDFontType2',
      BaseFont: 'ABCDEF+Inter-Bold',
      CIDSystemInfo: { Registry: 'Adobe', Ordering: 'Identity', Supplement: 0 },
      DW: 600,
    }),
  )
  const type0Ref = doc.context.register(
    doc.context.obj({
      Type: 'Font',
      Subtype: 'Type0',
      BaseFont: 'ABCDEF+Inter-Bold',
      Encoding: 'Identity-H',
      DescendantFonts: [cidFontRef],
      ToUnicode: toUnicodeRef,
    }),
  )
  page.node.set(PDFName.of('Resources'), doc.context.obj({ Font: { F1: type0Ref } }))
  const stream = doc.context.flateStream(
    'BT /F1 12 Tf 1 0 0 1 40 200 Tm <00040005000600050001> Tj 0 -20 Td <00020001000600010001> Tj ET',
  )
  page.node.set(PDFName.of('Contents'), doc.context.register(stream))
  const original = new Uint8Array(await doc.save({ useObjectStreams: false }))

  // Strict mode: rejects missing glyphs
  const strictItems = await inspectPdf(original, { open: openInNode, fontFallback: 'none' })
  assert.deepEqual(strictItems[0]?.unsupportedChars('99.00'), ['9'])
  await assert.rejects(
    applyPdfEdits(original, new Map([[strictItems[0]!.id, '99.00']]), { open: openInNode, fontFallback: 'none' }),
    PdfEditError,
  )

  // Auto mode: preserves native font when possible, falls back to Helvetica-Bold when needed
  const items = await inspectPdf(original, { open: openInNode })
  const item = items[0]
  assert.ok(item)
  assert.deepEqual(item.unsupportedChars('99.00 €'), [])
  assert.deepEqual(item.fallbackChars?.('99.00 €'), ['9', '€'])
  assert.deepEqual(item.unsupportedChars('99.00 🚀'), ['🚀'])

  const edited = await applyPdfEdits(original, new Map([[item.id, '99.00 €']]), { open: openInNode })
  const [text] = await extractText(edited)
  assert.ok(text?.includes('99.00 €'))
  assert.ok(text?.includes('10.00'))
  assert.deepEqual(pageFontKeys(await PDFDocument.load(edited)), ['F1', 'F_FB1'])
})

test('standard-font fallback splits a TJ array cleanly while preserving untouched columns', async () => {
  const doc = await PDFDocument.create()
  const page = doc.addPage([500, 300])
  const cmap = [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin begincmap',
    '1 begincodespacerange <0000> <FFFF> endcodespacerange',
    '6 beginbfchar',
    '<0001> <0041>', // A
    '<0002> <0042>', // B
    '<0003> <0034>', // 4
    '<0004> <0035>', // 5
    '<0005> <002E>', // .
    '<0006> <0030>', // 0
    'endbfchar',
    'endcmap end end',
  ].join('\n')
  const toUnicodeRef = doc.context.register(doc.context.flateStream(cmap))
  const cidFontRef = doc.context.register(
    doc.context.obj({
      Type: 'Font',
      Subtype: 'CIDFontType2',
      BaseFont: 'ABCDEF+TimesNewRoman',
      CIDSystemInfo: { Registry: 'Adobe', Ordering: 'Identity', Supplement: 0 },
      DW: 600,
    }),
  )
  const type0Ref = doc.context.register(
    doc.context.obj({
      Type: 'Font',
      Subtype: 'Type0',
      BaseFont: 'ABCDEF+TimesNewRoman',
      Encoding: 'Identity-H',
      DescendantFonts: [cidFontRef],
      ToUnicode: toUnicodeRef,
    }),
  )
  page.node.set(PDFName.of('Resources'), doc.context.obj({ Font: { F1: type0Ref } }))
  const stream = doc.context.flateStream(
    'BT /F1 12 Tf 1 0 0 1 40 200 Tm [<00010001> -4000 <00030004000500040006> -4000 <00020002>] TJ ET',
  )
  page.node.set(PDFName.of('Contents'), doc.context.register(stream))
  const original = new Uint8Array(await doc.save({ useObjectStreams: false }))

  const items = await inspectPdf(original, { open: openInNode })
  const middle = items[1]
  assert.ok(middle)

  const edited = await applyPdfEdits(original, new Map([[middle.id, '99.95 €']]), { open: openInNode })
  const [text] = await extractText(edited)
  assert.ok(text?.includes('AA'))
  assert.ok(text?.includes('99.95 €'))
  assert.ok(text?.includes('BB'))
})

test('edits AcroForm text fields and combined page text + form edits in one save', async () => {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const page = doc.addPage([400, 300])
  page.drawText('Clinic One', { x: 40, y: 250, size: 12, font })
  const field = doc.getForm().createTextField('patient.name')
  field.setText('Ana Garcia')
  field.addToPage(page, { x: 40, y: 180, width: 200, height: 24 })
  const original = new Uint8Array(await doc.save({ useObjectStreams: false }))

  const items = await inspectPdf(original, { open: openInNode })
  const formItem = items.find((i) => i.kind === 'form' && i.label === 'patient.name')
  const textItem = items.find((i) => i.kind === 'text' && i.text === 'Clinic One')
  assert.ok(formItem && textItem)

  const edited = await applyPdfEdits(
    original,
    new Map([
      [textItem.id, 'Clinic Two'],
      [formItem.id, 'Bruno Garcia'],
    ]),
    { open: openInNode },
  )

  const afterItems = await inspectPdf(edited, { open: openInNode })
  assert.equal(afterItems.find((i) => i.kind === 'form' && i.label === 'patient.name')?.text, 'Bruno Garcia')
  assert.equal(afterItems.find((i) => i.kind === 'text')?.text, 'Clinic Two')
})

test('edits text inside a Form XObject stream and preserves its dictionary', async () => {
  const doc = await PDFDocument.create()
  const page = doc.addPage([400, 300])
  const fontRef = doc.context.register(
    doc.context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' }),
  )
  const xobjStream = doc.context.flateStream('BT /F1 12 Tf 1 0 0 1 10 20 Tm (Ref A-17) Tj ET')
  xobjStream.dict.set(PDFName.of('Type'), PDFName.of('XObject'))
  xobjStream.dict.set(PDFName.of('Subtype'), PDFName.of('Form'))
  xobjStream.dict.set(PDFName.of('BBox'), doc.context.obj([0, 0, 200, 50]))
  xobjStream.dict.set(PDFName.of('Resources'), doc.context.obj({ Font: { F1: fontRef } }))
  const xobjRef = doc.context.register(xobjStream)

  page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { Fm1: xobjRef } }))
  page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream('q 1 0 0 1 40 200 cm /Fm1 Do Q')))
  const original = new Uint8Array(await doc.save({ useObjectStreams: false }))

  const items = await inspectPdf(original, { open: openInNode })
  const item = items[0]
  assert.ok(item)

  const edited = await applyPdfEdits(original, new Map([[item.id, 'Ref A-18']]), { open: openInNode })
  const [text] = await extractText(edited)
  assert.ok(text?.includes('Ref A-18'))

  const afterDoc = await PDFDocument.load(edited)
  const res = afterDoc.context.lookup(afterDoc.getPages()[0]?.node.get(PDFName.of('Resources')))
  const xobjs = res instanceof PDFDict ? afterDoc.context.lookup(res.get(PDFName.of('XObject'))) : null
  const ref = xobjs instanceof PDFDict ? xobjs.get(PDFName.of('Fm1')) : null
  const form = ref instanceof PDFRef ? afterDoc.context.lookup(ref) : ref
  assert.equal(form instanceof PDFStream, true)
  if (form instanceof PDFStream) {
    assert.deepEqual(form.dict.get(PDFName.of('Subtype')), PDFName.of('Form'))
    assert.equal(form.dict.has(PDFName.of('BBox')), true)
  }
})

test('returns no editable items for a page with no text or form fields', async () => {
  const doc = await PDFDocument.create()
  doc.addPage([400, 300])
  const blank = new Uint8Array(await doc.save())
  assert.deepEqual(await inspectPdf(blank, { open: openInNode }), [])
})
