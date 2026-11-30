import { open, readFile, stat } from 'node:fs/promises'
import { extname } from 'node:path'
import yauzl from 'yauzl'
import type { BriefUpload } from '../shared/liveBrief'

/** the documents a meeting can take, read on this computer only */
export const BRIEF_EXTENSIONS = ['txt', 'md', 'markdown', 'pdf', 'docx'] as const
export const MAX_TEXT_FILE_BYTES = 1024 * 1024
export const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024
/** about 100 pages of text: more than a person can use in a meeting, and quick to embed */
export const MAX_DOCUMENT_CHARS = 400_000
/** a .docx's text is one XML file; a bigger one is not a document a person wrote */
const MAX_DOCX_XML_BYTES = 50 * 1024 * 1024

export type BriefFileResult = { text: string } | { error: Exclude<BriefUpload, 'saved' | 'cancelled'> }

const tidy = (text: string) => text.replace(/\r\n?/gu, '\n').replace(/[ \t ]+\n/gu, '\n').replace(/\n{3,}/gu, '\n\n').trim()

async function readText(path: string): Promise<BriefFileResult> {
  const file = await open(path, 'r')
  try {
    const { size } = await file.stat()
    if (size > MAX_TEXT_FILE_BYTES) return { error: 'too-large' }
    const buffer = await file.readFile()
    if (buffer.length > MAX_TEXT_FILE_BYTES) return { error: 'too-large' }
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer)
      return text.includes('\0') ? { error: 'unsupported' } : { text }
    } catch { return { error: 'unsupported' } }
  } finally { await file.close() }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const unescapeXml = (text: string) => text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/giu, (_, e: string) =>
  e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITIES[e.toLowerCase()])

/**
 * A Word document's text: one paragraph per <w:p>, headings (Heading 1–6, Title) as Markdown headings so they become
 * labels, tabs and line breaks kept. Formatting, images and comments are left out.
 */
export function docxXmlText(xml: string): string {
  // deleted (tracked) text and field codes are not the document's words; an empty <w:p/> would swallow the next one
  const body = xml.replace(/<w:(?:del|instrText|delText)\b[^>]*>[\s\S]*?<\/w:(?:del|instrText|delText)>/gu, '').replace(/<w:p\b[^>]*\/>/gu, '')
  const paragraphs: string[] = []
  for (const [, p] of body.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/gu)) {
    const style = /<w:pStyle\b[^>]*w:val="([^"]+)"/u.exec(p)?.[1] ?? ''
    let raw = ''
    for (const m of p.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:(?:br|cr)\b[^>]*\/>/gu))
      raw += m[1] ?? (m[0].startsWith('<w:tab') ? '\t' : '\n')
    const text = unescapeXml(raw).trim()
    if (!text) continue
    const heading = /^(?:heading|titre|überschrift|titulo|título|titolo)\s*([1-6])$/iu.exec(style)?.[1] ?? (/^(?:title|titre)$/iu.test(style) ? '1' : '')
    paragraphs.push(heading ? `${'#'.repeat(Number(heading))} ${text.replace(/\s+/gu, ' ')}` : text)
  }
  return paragraphs.join('\n\n')
}

function docxXml(buffer: Buffer): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true }, (error, zip) => {
      if (error || !zip) return reject(error ?? new Error('not a zip'))
      let found = false
      zip.on('entry', (entry: yauzl.Entry) => {
        if (entry.fileName !== 'word/document.xml') { zip.readEntry(); return }
        found = true
        if (entry.uncompressedSize > MAX_DOCX_XML_BYTES) { zip.close(); return reject(new Error('too large')) }
        zip.openReadStream(entry, (e, stream) => {
          if (e || !stream) return reject(e ?? new Error('unreadable'))
          const chunks: Buffer[] = []
          let size = 0
          stream.on('data', (chunk: Buffer) => { size += chunk.length; if (size > MAX_DOCX_XML_BYTES) stream.destroy(new Error('too large')); else chunks.push(chunk) })
          stream.on('error', reject)
          stream.on('end', () => { zip.close(); resolve(Buffer.concat(chunks).toString('utf8')) })
        })
      })
      zip.on('end', () => { if (!found) resolve(undefined) })
      zip.on('error', reject)
      zip.readEntry()
    })
  })
}

type PdfItem = { str: string; hasEOL?: boolean; transform: number[]; height: number }

/**
 * A PDF's text with its paragraphs: lines from the text's positions, a paragraph where the gap to the next line is
 * well over a line's height, and a word split over two lines ("pay-ment") joined again. Scanned pages have no text.
 */
export function pdfLinesText(pages: PdfItem[][]): string {
  const paragraphs: string[] = []
  for (const items of pages) {
    let line = '', lineY: number | undefined, lineHeight = 0, paragraph = ''
    let lastY: number | undefined, lastHeight = 0
    const endParagraph = () => { if (paragraph.trim()) paragraphs.push(paragraph.replace(/\s+/gu, ' ').trim()); paragraph = '' }
    const endLine = () => {
      const text = line.trim()
      line = ''
      if (!text) return
      if (lastY !== undefined && lineY !== undefined && Math.abs(lastY - lineY) > 1.7 * Math.max(lastHeight, lineHeight, 1)) endParagraph()
      paragraph = /[\p{L}]-$/u.test(paragraph) && /^\p{Ll}/u.test(text) ? paragraph.slice(0, -1) + text : paragraph ? `${paragraph} ${text}` : text
      lastY = lineY; lastHeight = lineHeight
      lineY = undefined
    }
    for (const item of items) {
      const y = item.transform[5]
      if (lineY !== undefined && item.str.trim() && Math.abs(y - lineY) > Math.max(item.height, lineHeight, 1) * 0.5) endLine()
      if (item.str) { if (lineY === undefined && item.str.trim()) { lineY = y; lineHeight = item.height } line += item.str }
      if (item.hasEOL) endLine()
    }
    endLine()
    endParagraph()
  }
  return paragraphs.join('\n\n')
}

/**
 * The installer leaves out the reader's canvas package (electron-builder.yml): it only draws pages, and text needs no
 * drawing. Loading, the reader says once that it is missing and drawing "may be broken"; those lines alone are let go.
 */
const CANVAS_MISSING = /^Warning: (?:Cannot load "@napi-rs\/canvas"|Cannot polyfill `(?:DOMMatrix|Path2D)`)/u
let pdfjsLoading: Promise<typeof import('pdfjs-dist/legacy/build/pdf.mjs')> | undefined
const loadPdfjs = () => pdfjsLoading ??= (async () => {
  const warn = console.warn
  console.warn = (...args: unknown[]) => { if (!(typeof args[0] === 'string' && CANVAS_MISSING.test(args[0]))) warn(...args) }
  try { return await import('pdfjs-dist/legacy/build/pdf.mjs') } finally { console.warn = warn }
})()

async function readPdf(buffer: Buffer): Promise<BriefFileResult> {
  // Mozilla's PDF reader, in this process: nothing leaves the computer, no script in the file runs
  const pdfjs = await loadPdfjs()
  // errors only: odd fonts and the like in a PDF are not the log's business
  const task = pdfjs.getDocument({ data: new Uint8Array(buffer), useSystemFonts: false, disableFontFace: true, enableXfa: false, stopAtErrors: false, verbosity: pdfjs.VerbosityLevel.ERRORS })
  try {
    const doc = await task.promise
    const pages: PdfItem[][] = []
    let chars = 0
    for (let n = 1; n <= doc.numPages && chars <= MAX_DOCUMENT_CHARS; n++) {
      const page = await doc.getPage(n)
      const items = (await page.getTextContent()).items.flatMap(i => 'str' in i ? [{ str: i.str, hasEOL: i.hasEOL, transform: i.transform, height: i.height }] : [])
      chars += items.reduce((sum, i) => sum + i.str.length, 0)
      pages.push(items)
      page.cleanup()
    }
    if (chars > MAX_DOCUMENT_CHARS) return { error: 'too-large' }
    return { text: pdfLinesText(pages) }
  } catch (error) {
    return { error: (error as { name?: string })?.name === 'PasswordException' ? 'protected' : 'unsupported' }
  } finally { await task.destroy().catch(() => {}) }
}

/** A document for the meeting copilot, read here: plain text, Markdown, PDF or Word (.docx). */
export async function readBriefFile(path: string): Promise<BriefFileResult> {
  const ext = extname(path).slice(1).toLowerCase()
  if (!(BRIEF_EXTENSIONS as readonly string[]).includes(ext)) return { error: 'unsupported' }
  const info = await stat(path)
  if (!info.isFile()) return { error: 'unsupported' }
  if (info.size > MAX_DOCUMENT_BYTES) return { error: 'too-large' }
  let result: BriefFileResult
  if (ext === 'pdf') result = await readPdf(await readFile(path))
  else if (ext === 'docx') {
    const xml = await docxXml(await readFile(path)).catch(() => undefined)
    result = xml === undefined ? { error: 'unsupported' } : { text: docxXmlText(xml) }
  } else result = await readText(path)
  if ('error' in result) return result
  const text = tidy(result.text)
  if (!text) return { error: ext === 'pdf' ? 'no-text' : 'empty' }
  if (text.length > MAX_DOCUMENT_CHARS) return { error: 'too-large' }
  return { text }
}
