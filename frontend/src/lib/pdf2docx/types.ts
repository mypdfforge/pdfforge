export interface PdfToDocxOptions {
  mode?: 'flow' | 'exact';
  enableOcr?: boolean;
  ocrLanguage?: string;
  vectorDpi?: number;
  detectHeadersFooters?: boolean;
  fontCondensation?: boolean;
  useMlLayout?: boolean;
  mlLayoutModelUrl?: string;
  pageRange?: { start: number; end: number };
  password?: string;
  signal?: AbortSignal;
  onProgress?: (event: ConversionProgress) => void;
}

export interface ConversionProgress {
  stage: 'loading' | 'extracting' | 'ocr' | 'analyzing' | 'compiling' | 'done';
  currentPage: number;
  totalPages: number;
  percent: number;
  message: string;
}

export interface ConversionResult {
  docxBytes: Uint8Array;
  stats: {
    pageCount: number;
    tablesDetected: number;
    imagesExtracted: number;
    vectorRegionsRasterized: number;
    ocrPagesProcessed: number;
    durationMs: number;
  };
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TextSpan {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  baselineY: number;
  fontName: string;
  fontSize: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  superScript?: boolean;
  subScript?: boolean;
  color: string;
  angle: number;
  mcid?: number | null;
  linkUri?: string | null;
  isRtl?: boolean;
  /** Generic family hint from the PDF font descriptor (used when the font name is not a real Word font). */
  fontClass?: 'sans' | 'serif' | 'mono';
  renderMode?: number;
  alpha?: number;
}

export interface VectorLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  isHorizontal: boolean;
  isVertical: boolean;
  stroke: string | null;
  lineWidth: number;
  dashed?: boolean;
}

export interface VectorRect extends Rect {
  fill: string | null;
  stroke: string | null;
  lineWidth: number;
  alpha: number;
}

export interface VectorCluster extends Rect {
  hasCurves: boolean;
}

export interface ExtractedImage extends Rect {
  data: Uint8Array;
  ext: 'png' | 'jpg';
  pxW: number;
  pxH: number;
}

export interface LinkAnnot extends Rect {
  uri: string;
}

export type StructRole =
  | 'H1' | 'H2' | 'H3' | 'H4' | 'H5' | 'H6'
  | 'P' | 'Table' | 'TR' | 'TH' | 'TD'
  | 'L' | 'LI' | 'Lbl' | 'LBody' | 'Figure' | 'Artifact';

export interface PageIR {
  pageIndex: number;
  width: number;
  height: number;
  rotation: number;
  spans: TextSpan[];
  lines: VectorLine[];
  rects: VectorRect[];
  artworkClusters: VectorCluster[];
  images: ExtractedImage[];
  links: LinkAnnot[];
  structRoles: Map<number, StructRole>;
  isScanned: boolean;
  isEmpty: boolean;
}

export interface WordLine {
  x: number;
  y: number;
  xEnd: number;
  w: number;
  h: number;
  baselineY: number;
  fontSize: number;
  fontName: string;
  bold: boolean;
  italic: boolean;
  text: string;
  spans: TextSpan[];
  isRtl: boolean;
  role?: StructRole | null;
  band?: 'header' | 'footer' | null;
  furnKey?: string | null;
  isWatermark?: boolean;
}

export interface ListInfo {
  kind: 'bullet' | 'number';
  reference: string;
  level: number;
  marker: string;
}

export interface ParagraphBlock {
  type: 'paragraph';
  x: number;
  y: number;
  w: number;
  h: number;
  lines: WordLine[];
  text: string;
  spans: TextSpan[];
  headingLevel?: 1 | 2 | 3 | 4;
  alignment: 'left' | 'center' | 'right' | 'both';
  spaceBeforePt?: number;
  spaceAfterPt?: number;
  lineHeightPt?: number;
  bottomBorder?: { color: string; sz: number } | null;
  shading?: string | null;
  border?: { color: string; sz: number } | null;
  list?: ListInfo | null;
  indentLeftPt?: number;
  hangingPt?: number;
  isCode?: boolean;
  pdfLineWidthPt?: number;
  fontName: string;
  fontSize: number;
  isPageBreak?: boolean;
  isRtl?: boolean;
  /** Native Word paragraph box (shaded/bordered callout or code block) - replaces 1x1 tables. */
  box?: ParagraphBox | null;
  /** Zero-text paragraph that only reserves vertical space (separates adjacent boxes/tables). */
  isSpacer?: boolean;
  /** Force a page break before this paragraph (page start). */
  pageBreakBefore?: boolean;
  tabStops?: Array<{ val: 'center' | 'right'; posPt: number }>;
}

export interface ParagraphBox {
  fill: string | null;
  stroke: string | null;
  strokeSz: number;
  leftColor?: string | null;
  leftSz?: number;
  /** Absolute geometry of the source container (page points, top-left origin). */
  x: number;
  w: number;
  padPt: number;
}

export interface CellBorder {
  style: 'single' | 'dashed' | 'dotted' | 'none';
  sz: number;
  color: string;
}

export interface TableCell {
  blocks: DocBlock[];
  text: string;
  columnSpan: number;
  vMerge?: 'restart' | 'continue';
  fill?: string | null;
  vAlign?: 'top' | 'center' | 'bottom';
  borders?: {
    top?: CellBorder;
    bottom?: CellBorder;
    left?: CellBorder;
    right?: CellBorder;
  };
  paddingPt?: { top: number; bottom: number; left: number; right: number };
}

export interface TableRow {
  cells: TableCell[];
  heightPt?: number;
  isHeader?: boolean;
}

export interface TableBlock {
  type: 'table';
  x: number;
  y: number;
  w: number;
  h: number;
  colWidthsPt: number[];
  rows: TableRow[];
  borderless?: boolean;
}

export interface ColumnBlock {
  type: 'columns';
  x: number;
  y: number;
  w: number;
  h: number;
  mode: 'table' | 'section';
  colWidthsPt: number[];
  columns: DocBlock[][];
  colShading?: (string | null)[];
}

export interface ImageBlock {
  type: 'image';
  x: number;
  y: number;
  w: number;
  h: number;
  data: Uint8Array;
  ext: 'png' | 'jpg';
  alignment?: 'left' | 'center' | 'right';
}

export type DocBlock = ParagraphBlock | TableBlock | ColumnBlock | ImageBlock;

export interface HeaderFooterItem {
  blocks: DocBlock[];
  hasPageNumber: boolean;
}

export interface AnalyzedPage {
  pageIndex: number;
  width: number;
  height: number;
  blocks: DocBlock[];
  header?: HeaderFooterItem | null;
  footer?: HeaderFooterItem | null;
}
