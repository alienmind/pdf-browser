# pdf-browser

In-browser PDF viewer and in-place PDF text and form editor.

- Core (`pdf-browser`): inspects editable text runs and AcroForm fields (`inspectPdf`), and patches content streams, `TJ` arrays, Form XObjects, and AcroForm fields (`applyPdfEdits`) without rasterizing or drawing opaque boxes over the page.
- Font handling: keeps the PDF's own font whenever every typed character exists in it. If an edit uses WinAnsi characters missing from a subsetted font, it falls back to a matching standard Type1 font (`Helvetica`, `Times-Roman`, or `Courier`, with regular, bold, and italic variants) for that text run only. Pass `fontFallback: 'none'` to forbid new fonts.
- React components (`pdf-browser/react`): `FilePreview`, `FullWindow`, `FileView`, `FileButton`, and `FileRow` with viewport-based canvas rendering, zoom, browser Back-button modal closing, CSS custom property theming (`--fv-*`), and `enLabels` / `esLabels`.
- Imperative API (`pdf-browser/embed`): `openFileViewer(...)` for vanilla JS and non-React apps.
- Self-hosted assets: configure the `pdfjs-dist` worker, standard fonts, and WASM decoders with `configurePdfAssets(...)` so the viewer makes no external requests.

## Install

```bash
pnpm add pdf-browser
```

## React + Vite

```tsx
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import { configurePdfAssets } from 'pdf-browser'
import { FilePreview, esLabels } from 'pdf-browser/react'
import 'pdf-browser/styles.css'

const assetUrls = {
  ...import.meta.glob<string>('../node_modules/pdfjs-dist/standard_fonts/*.{ttf,pfb}', {
    query: '?url',
    import: 'default',
    eager: true,
  }),
  ...import.meta.glob<string>('../node_modules/pdfjs-dist/wasm/{openjpeg,jbig2}.wasm', {
    query: '?url',
    import: 'default',
    eager: true,
  }),
}
configurePdfAssets({ workerSrc: workerUrl, assetUrls })

export function InvoiceViewer({ url }: { url: string }) {
  return (
    <FilePreview
      url={url}
      file="invoice.pdf"
      name="Invoice 2026-001"
      labels={esLabels}
      onSave={async (bytes) => {
        const res = await fetch(url, { method: 'PUT', body: bytes })
        return res.ok ? null : 'Could not save PDF.'
      }}
      onClose={() => {}}
    />
  )
}
```

## Core API (framework-agnostic)

```ts
import { applyPdfEdits, inspectPdf } from 'pdf-browser'

const items = await inspectPdf(pdfBytes)
const edited = await applyPdfEdits(pdfBytes, new Map([[items[0].id, 'Updated text']]))
```

## Imperative embed (vanilla JS)

```ts
import { configurePdfAssets, esLabels } from 'pdf-browser'
import { openFileViewer } from 'pdf-browser/embed'
import 'pdf-browser/styles.css'

openFileViewer({
  url: '/api/invoices/1/pdf',
  file: 'invoice.pdf',
  name: 'Invoice 2026-001',
  labels: esLabels,
  onSave: async (bytes) => {
    await fetch('/api/invoices/1/pdf', { method: 'PUT', body: bytes })
  },
})
```

## Theming

Override `--fv-*` CSS custom properties in your stylesheet:

```css
:root {
  --fv-bg: #f8fafc;
  --fv-surface: #ffffff;
  --fv-primary: #1e293b;
  --fv-accent: #d97706;
  --fv-info: #2563eb;
}
```

## Scripts

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build
```
