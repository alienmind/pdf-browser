export interface ViewerLabels {
  previewAria: (name: string) => string
  fullScreen: string
  hidePreview: string
  openInNewTab: string
  close: string
  zoomOut: string
  zoomIn: string
  editText: string
  editButton: string
  cancel: string
  save: string
  saving: string
  editRegionAria: string
  readingEditableText: string
  openForEditError: string
  saveEditError: string
  noEditableText: string
  editHint: string
  pendingChanges: (count: number) => string
  formFieldLabel: (label: string) => string
  pageTextLabel: (page: number) => string
  undo: string
  editFieldAria: (label?: string) => string
  apply: string
  unsupportedCharsError: (chars: string[]) => string
  fallbackCharsNotice: (chars: string[]) => string
  pagesRegionAria: string
  unsupportedFileNote: string
  pictureErrorNote: string
  unauthorizedError: string
  notFoundError: string
  passwordError: string
  pdfLoadError: string
  opening: string
  pageLoadError: (page: number) => string
  pageAria: (page: number, total: number) => string
  overlayItemAria: (text: string, label?: string) => string
}

const quoteList = (chars: string[]) => chars.map((c) => `"${c}"`).join(', ')

export const enLabels: ViewerLabels = {
  previewAria: (name) => `Preview of ${name}`,
  fullScreen: 'Show over the whole window',
  hidePreview: 'Hide preview',
  openInNewTab: 'Open in a new tab',
  close: 'Close',
  zoomOut: 'Smaller',
  zoomIn: 'Larger',
  editText: 'Edit text',
  editButton: 'Edit',
  cancel: 'Cancel',
  save: 'Save',
  saving: 'Saving',
  editRegionAria: 'Edit PDF text',
  readingEditableText: 'Reading editable text...',
  openForEditError: 'This PDF could not be opened for editing.',
  saveEditError: 'The edited PDF could not be saved.',
  noEditableText: 'This PDF has no editable text (it may be a scan or an image).',
  editHint: 'Tap or click highlighted text on the page to edit it.',
  pendingChanges: (count) => `${count} ${count === 1 ? 'change' : 'changes'} ready to save.`,
  formFieldLabel: (label) => `Form field: ${label}`,
  pageTextLabel: (page) => `Page ${page} text`,
  undo: 'Undo',
  editFieldAria: (label) => (label ? `Edit ${label}` : 'Edit text'),
  apply: 'Apply',
  unsupportedCharsError: (chars) => `Cannot encode these characters: ${quoteList(chars)}.`,
  fallbackCharsNotice: (chars) => `Original font is missing ${quoteList(chars)}; this snippet will use a matching standard font.`,
  pagesRegionAria: 'Pages',
  unsupportedFileNote: 'This kind of file cannot be shown here. Open it in a new tab to save it.',
  pictureErrorNote: 'This image cannot be shown. Try opening it in a new tab.',
  unauthorizedError: 'You are signed out. Reload the page to sign in again.',
  notFoundError: 'Could not find this file.',
  passwordError: 'This PDF is password protected. Open it in a new tab.',
  pdfLoadError: 'This PDF cannot be shown. Try opening it in a new tab.',
  opening: 'Opening...',
  pageLoadError: (page) => `Page ${page} cannot be shown.`,
  pageAria: (page, total) => `Page ${page} of ${total}`,
  overlayItemAria: (text, label) => (label ? `Edit ${label}: ${text}` : `Edit "${text}"`),
}

export const esLabels: ViewerLabels = {
  previewAria: (name) => `Vista previa de ${name}`,
  fullScreen: 'Pantalla completa',
  hidePreview: 'Ocultar vista previa',
  openInNewTab: 'Abrir en una pestaña nueva',
  close: 'Cerrar',
  zoomOut: 'Reducir',
  zoomIn: 'Ampliar',
  editText: 'Editar texto',
  editButton: 'Editar',
  cancel: 'Cancelar',
  save: 'Guardar',
  saving: 'Guardando',
  editRegionAria: 'Editar texto del PDF',
  readingEditableText: 'Leyendo texto editable...',
  openForEditError: 'No se pudo abrir este PDF para editarlo.',
  saveEditError: 'No se pudo guardar el PDF editado.',
  noEditableText: 'Este PDF no contiene texto editable (puede ser un escaneo o una imagen).',
  editHint: 'Toca o haz clic en el texto resaltado de la página para editarlo.',
  pendingChanges: (count) => `${count} ${count === 1 ? 'cambio listo' : 'cambios listos'} para guardar.`,
  formFieldLabel: (label) => `Campo: ${label}`,
  pageTextLabel: (page) => `Texto en página ${page}`,
  undo: 'Deshacer',
  editFieldAria: (label) => (label ? `Editar ${label}` : 'Editar texto'),
  apply: 'Aplicar',
  unsupportedCharsError: (chars) => `No se pueden escribir estos caracteres: ${quoteList(chars)}.`,
  fallbackCharsNotice: (chars) => `La fuente original no incluye ${quoteList(chars)}; este fragmento se guardará con una fuente estándar equivalente.`,
  pagesRegionAria: 'Páginas',
  unsupportedFileNote: 'Este tipo de archivo no se puede mostrar aquí. Ábrelo en una pestaña nueva para guardarlo.',
  pictureErrorNote: 'No se puede mostrar esta imagen. Prueba a abrirla en una pestaña nueva.',
  unauthorizedError: 'La sesión ha caducado. Recarga la página para entrar de nuevo.',
  notFoundError: 'No se pudo encontrar este archivo.',
  passwordError: 'Este PDF tiene contraseña. Ábrelo en una pestaña nueva.',
  pdfLoadError: 'No se puede mostrar este PDF. Prueba a abrirlo en una pestaña nueva.',
  opening: 'Abriendo...',
  pageLoadError: (page) => `No se puede mostrar la página ${page}.`,
  pageAria: (page, total) => `Página ${page} de ${total}`,
  overlayItemAria: (text, label) => (label ? `Editar ${label}: ${text}` : `Editar "${text}"`),
}
