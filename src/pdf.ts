import { AnnotationMode, getDocument, GlobalWorkerOptions, type PDFDocumentLoadingTask } from 'pdfjs-dist/legacy/build/pdf.mjs'

export type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'

export interface PdfAssetsConfig {
  /** URL for the pdf.js web worker (`pdf.worker.min.mjs`). */
  workerSrc?: string
  /** Map of asset basename (e.g. `LiberationSans-Regular.ttf`, `openjpeg.wasm`) to its self-hosted URL. */
  assetUrls?: ReadonlyMap<string, string> | Readonly<Record<string, string>>
  /** Base URL serving `standard_fonts/` and `wasm/` assets if `assetUrls` is not provided. */
  assetsBaseUrl?: string
  /** Custom loader for pdf.js binary assets (standard fonts & wasm decoders). */
  fetchAsset?: (filename: string) => Promise<Uint8Array>
}

let configuredAssetUrls: Map<string, string> | null = null
let configuredAssetsBaseUrl: string | null = null
let configuredFetchAsset: ((filename: string) => Promise<Uint8Array>) | null = null

/**
 * Configures self-hosted pdf.js assets (worker, standard fonts, wasm decoders) so the viewer
 * makes zero external network requests. Call once at app startup before opening PDFs.
 */
export function configurePdfAssets(config: PdfAssetsConfig): void {
  if (config.workerSrc !== undefined) {
    GlobalWorkerOptions.workerSrc = config.workerSrc
  }
  if (config.assetUrls !== undefined) {
    configuredAssetUrls =
      config.assetUrls instanceof Map
        ? new Map(config.assetUrls)
        : new Map(
            Object.entries(config.assetUrls).map(([file, url]) => [
              file.includes('/') ? file.slice(file.lastIndexOf('/') + 1) : file,
              url,
            ]),
          )
  }
  if (config.assetsBaseUrl !== undefined) {
    configuredAssetsBaseUrl = config.assetsBaseUrl.replace(/\/+$/, '')
  }
  if (config.fetchAsset !== undefined) {
    configuredFetchAsset = config.fetchAsset
  }
}

class ConfiguredBinaryDataFactory {
  async fetch({ filename }: { filename: string }): Promise<Uint8Array> {
    if (configuredFetchAsset) return configuredFetchAsset(filename)
    const base = filename.includes('/') ? filename.slice(filename.lastIndexOf('/') + 1) : filename
    const url =
      configuredAssetUrls?.get(base) ??
      configuredAssetUrls?.get(filename) ??
      (configuredAssetsBaseUrl ? `${configuredAssetsBaseUrl}/${filename.replace(/^\/+/, '')}` : undefined)
    const response = url ? await fetch(url) : undefined
    if (!response || !response.ok) throw new Error(`Missing PDF asset: ${filename}`)
    return new Uint8Array(await response.arrayBuffer())
  }
}

export function openPdf(data: Uint8Array): PDFDocumentLoadingTask {
  const hasCustomAssets = configuredFetchAsset !== null || configuredAssetUrls !== null || configuredAssetsBaseUrl !== null
  return getDocument({
    data,
    ...(hasCustomAssets ? { BinaryDataFactory: ConfiguredBinaryDataFactory } : {}),
    useWorkerFetch: false,
    enableXfa: false,
  })
}

/** Phones refuse a canvas that is too large, and show nothing. */
const MOST_PIXELS = 16_000_000

export function scaleFor(page: { width: number; height: number }, shownWidth: number, density: number): number {
  const wanted = (shownWidth * density) / page.width
  return Math.min(wanted, Math.sqrt(MOST_PIXELS / (page.width * page.height)))
}

export const FORMS = AnnotationMode.ENABLE
