mod layout;
mod model;
mod parse;
mod pdf;
mod subset;

use wasm_bindgen::prelude::*;

#[derive(Default)]
pub struct FontData {
    pub regular: Option<Vec<u8>>,
    pub bold: Option<Vec<u8>>,
    pub italic: Option<Vec<u8>>,
    pub bold_italic: Option<Vec<u8>>,
    pub fallbacks: Vec<Vec<u8>>,
}

#[wasm_bindgen]
pub struct Converter {
    fonts: FontData,
}

#[wasm_bindgen]
impl Converter {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Converter {
        Converter {
            fonts: FontData::default(),
        }
    }

    /// Register font variants: 'regular' (or default), 'bold', 'italic', 'bold-italic'
    #[wasm_bindgen(js_name = registerFont)]
    pub fn register_font(&mut self, variant: &str, data: Vec<u8>) {
        let lower = variant.to_lowercase();
        if lower.contains("bold") && lower.contains("italic") {
            self.fonts.bold_italic = Some(data);
        } else if lower.contains("bold") {
            self.fonts.bold = Some(data);
        } else if lower.contains("italic") {
            self.fonts.italic = Some(data);
        } else {
            self.fonts.regular = Some(data);
        }
    }

    /// Register fallback font data for multi-lingual and non-Latin scripts
    #[wasm_bindgen(js_name = registerFallbackFont)]
    pub fn register_fallback_font(&mut self, data: Vec<u8>) {
        self.fonts.fallbacks.push(data);
    }

    /// Returns PDF bytes. Warnings via lastWarnings-style: joined by \n in the error-free path.
    pub fn convert(&self, docx: &[u8]) -> Result<Vec<u8>, JsValue> {
        let reg_bytes = self
            .fonts
            .regular
            .as_ref()
            .ok_or_else(|| JsValue::from_str("registerFont (regular/default) first"))?;
        let reg_face = ttf_parser::Face::parse(reg_bytes, 0)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;

        let bold_face = self
            .fonts
            .bold
            .as_ref()
            .and_then(|b| ttf_parser::Face::parse(b, 0).ok());
        let italic_face = self
            .fonts
            .italic
            .as_ref()
            .and_then(|b| ttf_parser::Face::parse(b, 0).ok());
        let bi_face = self
            .fonts
            .bold_italic
            .as_ref()
            .and_then(|b| ttf_parser::Face::parse(b, 0).ok());

        let mut fb_faces = Vec::new();
        for b in &self.fonts.fallbacks {
            if let Ok(f) = ttf_parser::Face::parse(b, 0) {
                fb_faces.push(f);
            }
        }

        let faces = layout::FaceSet {
            regular: &reg_face,
            bold: bold_face.as_ref(),
            italic: italic_face.as_ref(),
            bold_italic: bi_face.as_ref(),
            fallbacks: &fb_faces,
            regular_bytes: reg_bytes,
            bold_bytes: self.fonts.bold.as_deref(),
            italic_bytes: self.fonts.italic.as_deref(),
            bold_italic_bytes: self.fonts.bold_italic.as_deref(),
            fallback_bytes: &self.fonts.fallbacks,
        };

        let doc = parse::parse(docx).map_err(|e| JsValue::from_str(&e))?;
        let pages = layout::layout(&doc, &faces);

        let font_bytes_set = pdf::FontBytesSet {
            regular: reg_bytes,
            bold: self.fonts.bold.as_deref(),
            italic: self.fonts.italic.as_deref(),
            bold_italic: self.fonts.bold_italic.as_deref(),
            fallbacks: &self.fonts.fallbacks,
        };

        Ok(pdf::write(&pages, &doc.page, &doc, &font_bytes_set, &faces))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn make_test_docx(body_xml: &str) -> Vec<u8> {
        let mut buf = std::io::Cursor::new(Vec::new());
        {
            let mut zip = zip::ZipWriter::new(&mut buf);
            let opts = zip::write::FileOptions::default();
            zip.start_file("[Content_Types].xml", opts).unwrap();
            zip.write_all(br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>"#).unwrap();
            zip.start_file("_rels/.rels", opts).unwrap();
            zip.write_all(br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"#).unwrap();
            zip.start_file("word/document.xml", opts).unwrap();
            let doc_xml = format!(
                r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>{}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body>
</w:document>"#,
                body_xml
            );
            zip.write_all(doc_xml.as_bytes()).unwrap();
            zip.finish().unwrap();
        }
        buf.into_inner()
    }

    fn load_faces<'a>(
        reg: &'a [u8],
        fb: &'a [Vec<u8>],
        reg_face: &'a ttf_parser::Face<'a>,
        fb_faces: &'a [ttf_parser::Face<'a>],
    ) -> layout::FaceSet<'a> {
        layout::FaceSet {
            regular: reg_face,
            bold: None,
            italic: None,
            bold_italic: None,
            fallbacks: fb_faces,
            regular_bytes: reg,
            bold_bytes: None,
            italic_bytes: None,
            bold_italic_bytes: None,
            fallback_bytes: fb,
        }
    }

    #[test]
    fn test_dingbats_rtl_url_code_and_compact_table() {
        let reg = std::fs::read("../frontend/public/wasm/docx2pdf/fonts/Arial-Regular.ttf").unwrap();
        let sym = std::fs::read("../frontend/public/wasm/docx2pdf/fonts/SegoeUISymbol.ttf").unwrap();
        let fb = vec![sym];
        let reg_face = ttf_parser::Face::parse(&reg, 0).unwrap();
        let fb_faces: Vec<_> = fb.iter().map(|b| ttf_parser::Face::parse(b, 0).unwrap()).collect();
        let faces = load_faces(&reg, &fb, &reg_face, &fb_faces);

        // 1. P0 Dingbats + Devanagari + Arabic + Hebrew + §09 w:br + §13 monospace
        let docx = make_test_docx(
            r#"<w:p><w:r><w:t>✔ Yes ✗ No ✔️ Done</w:t></w:r></w:p>
               <w:p><w:r><w:t>مرحباً بكم</w:t></w:r></w:p>
               <w:p><w:r><w:t>https://example.com/api/v1/executions?limit=50&amp;offset=100</w:t></w:r></w:p>
               <w:p><w:r><w:rPr><w:rFonts w:ascii="Consolas"/></w:rPr><w:tab/><w:t xml:space="preserve">  let x = 1;</w:t></w:r></w:p>
               <w:p><w:r><w:t>दस्तावेज़</w:t></w:r></w:p>
               <w:p><w:r><w:rPr><w:i/></w:rPr><w:t>3. Italic</w:t><w:br/></w:r><w:r><w:rPr><w:strike/></w:rPr><w:t>4. Strike</w:t><w:br/></w:r></w:p>"#,
        );
        let doc = parse::parse(&docx).unwrap();
        let pages = layout::layout(&doc, &faces);
        assert_eq!(pages.len(), 1);

        // Verify RTL span carries logical_text and shaped_glyphs
        let rtl_line = &pages[0].lines[1];
        assert_eq!(rtl_line.spans[0].logical_text.as_deref(), Some("مرحباً بكم"));
        assert!(rtl_line.spans[0].shaped_glyphs.as_ref().map(|g| !g.is_empty()).unwrap_or(false));

        // Verify code block preserves tab + leading spaces
        let code_line = &pages[0].lines[3];
        assert!(code_line.spans[0].text.starts_with("      let x = 1;"));

        // Verify §09 w:br between styled runs produces separate lines
        assert!(pages[0].lines.iter().any(|l| l.spans.iter().any(|s| s.text.contains("3. Italic"))));
        assert!(pages[0].lines.iter().any(|l| l.spans.iter().any(|s| s.text.contains("4. Strike"))));

        // Verify PDF output contains /Producer, /ActualText, and ToUnicode for ✔ (2714) and ✗ (2717)
        let font_bytes_set = pdf::FontBytesSet {
            regular: &reg,
            bold: None,
            italic: None,
            bold_italic: None,
            fallbacks: &fb,
        };
        let pdf_bytes = pdf::write(&pages, &doc.page, &doc, &font_bytes_set, &faces);
        let pdf_str = String::from_utf8_lossy(&pdf_bytes);
        assert!(pdf_str.contains("PDFForge docx2pdf"));
        assert!(pdf_str.contains("<2714>"));
        assert!(pdf_str.contains("<2717>"));

        // Page content streams are FlateDecode-compressed; inflate them to verify /ActualText
        let mut found_actual_text = false;
        for (i, w) in pdf_bytes.windows(6).enumerate() {
            if w == b"stream" {
                let start = i + 6 + usize::from(pdf_bytes.get(i + 6) == Some(&b'\r')) + 1;
                if let Some(end_rel) = pdf_bytes[start..].windows(9).position(|x| x == b"endstream") {
                    if let Ok(decompressed) = miniz_oxide::inflate::decompress_to_vec_zlib(&pdf_bytes[start..start + end_rel]) {
                        if String::from_utf8_lossy(&decompressed).contains("/ActualText") {
                            found_actual_text = true;
                            break;
                        }
                    }
                }
            }
        }
        assert!(found_actual_text, "Decompressed page stream should contain /ActualText");

        // Verify URL breaks at delimiter (not mid-word inside "executions") when constrained to narrow width
        let narrow_docx = make_test_docx(
            r#"<w:tbl><w:tblGrid><w:gridCol w:w="2200"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>https://example.com/api/v1/executions?limit=50</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"#,
        );
        let ndoc = parse::parse(&narrow_docx).unwrap();
        let npages = layout::layout(&ndoc, &faces);
        let joined: Vec<&str> = npages[0].lines.iter().map(|l| l.spans[0].text.as_str()).collect();
        assert!(joined.iter().any(|s| s.contains("executions")), "URL should not split mid-word: {:?}", joined);
    }
}
