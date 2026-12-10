import { strFromU8, unzipSync } from 'fflate';

export interface ValidatedDocx {
  files: Record<string, Uint8Array>;
  documentXml: string;
  stylesXml: string;
  numberingXml: string;
  relsXml: string;
  contentTypesXml: string;
  headerXml: string | null;
  footerXml: string | null;
  mediaKeys: string[];
}

const REQUIRED = [
  '[Content_Types].xml',
  '_rels/.rels',
  'word/document.xml',
  'word/_rels/document.xml.rels',
  'word/styles.xml',
  'word/numbering.xml',
  'word/settings.xml',
];

export function validateDocxArchive(docxBytes: Uint8Array): ValidatedDocx {
  const files = unzipSync(docxBytes);
  for (const req of REQUIRED) {
    if (!files[req]) throw new Error(`Missing required OOXML part: ${req}`);
  }

  const documentXml = strFromU8(files['word/document.xml']);
  const stylesXml = strFromU8(files['word/styles.xml']);
  const numberingXml = strFromU8(files['word/numbering.xml']);
  const relsXml = strFromU8(files['word/_rels/document.xml.rels']);
  const contentTypesXml = strFromU8(files['word/../[Content_Types].xml'] ? files['word/../[Content_Types].xml'] : files['[Content_Types].xml']);
  const headerXml = files['word/header1.xml'] ? strFromU8(files['word/header1.xml']) : null;
  const footerXml = files['word/footer1.xml'] ? strFromU8(files['word/footer1.xml']) : null;
  const mediaKeys = Object.keys(files).filter((k) => k.startsWith('word/media/'));

  for (const [name, xml] of [
    ['word/document.xml', documentXml],
    ['word/styles.xml', stylesXml],
    ['word/numbering.xml', numberingXml],
    ['word/_rels/document.xml.rels', relsXml],
    ['[Content_Types].xml', contentTypesXml],
  ] as const) {
    if (/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(xml)) {
      throw new Error(`Invalid XML 1.0 control char in ${name}`);
    }
    if (/\b(NaN|Infinity|undefined)\b/.test(xml)) {
      throw new Error(`Invalid numeric/undefined literal in ${name}`);
    }
  }

  // Verify every r:id / r:embed in document.xml exists in relsXml
  for (const m of documentXml.matchAll(/r:(?:id|embed)="(rId\d+)"/g)) {
    if (!relsXml.includes(`Id="${m[1]}"`)) {
      throw new Error(`Dangling relationship ID ${m[1]} in word/document.xml`);
    }
  }

  return {
    files,
    documentXml,
    stylesXml,
    numberingXml,
    relsXml,
    contentTypesXml,
    headerXml,
    footerXml,
    mediaKeys,
  };
}
