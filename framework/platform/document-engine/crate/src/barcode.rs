//! Draws the barcodes of a resolved document as rows of modules, which `document.typ` paints.

use barcoders::sym::{code39::Code39, code128::Code128, ean8::EAN8, ean13::EAN13, tf::TF};
use datamatrix::{DataMatrix, SymbolList};
use qrcode::{Color, EcLevel, QrCode};
use serde_json::{Value, json};

use crate::Problem;

/// Replaces the value of every barcode node by its modules, or names the values that cannot be one.
pub fn draw(document: &mut Value) -> Result<(), Vec<Problem>> {
    let mut problems = Vec::new();
    walk(document, &mut problems);
    if problems.is_empty() { Ok(()) } else { Err(problems) }
}

fn walk(value: &mut Value, problems: &mut Vec<Problem>) {
    match value {
        Value::Array(items) => items.iter_mut().for_each(|item| walk(item, problems)),
        Value::Object(node) if node.get("kind").and_then(Value::as_str) == Some("barcode") => {
            let text = |key: &str| node.get(key).and_then(Value::as_str).unwrap_or_default();
            match modules(text("symbology"), text("value")) {
                Some(rows) => {
                    node.insert("modules".into(), json!(rows));
                }
                None => problems.push(Problem {
                    kind: "barcode",
                    node: Some(text("id").into()),
                    page: None,
                    detail: text("value").into(),
                }),
            }
        }
        Value::Object(fields) => fields.values_mut().for_each(|field| walk(field, problems)),
        _ => {}
    }
}

/// Rows of `0` and `1`; a linear code has one row.
fn modules(symbology: &str, value: &str) -> Option<Vec<String>> {
    let row = |bits: Vec<u8>| vec![bits.iter().map(|bit| if *bit == 0 { '0' } else { '1' }).collect()];
    match symbology {
        "qr" => {
            let code = QrCode::with_error_correction_level(value, EcLevel::M).ok()?;
            let colors = code.to_colors();
            Some(
                colors
                    .chunks(code.width())
                    .map(|line| {
                        line.iter().map(|c| if *c == Color::Dark { '1' } else { '0' }).collect()
                    })
                    .collect(),
            )
        }
        "datamatrix" => {
            let code = DataMatrix::encode(value.as_bytes(), SymbolList::default()).ok()?;
            let bitmap = code.bitmap();
            let mut rows = vec![vec!['0'; bitmap.width()]; bitmap.height()];
            for (x, y) in bitmap.pixels() {
                rows[y][x] = '1';
            }
            Some(rows.into_iter().map(|line| line.into_iter().collect()).collect())
        }
        // Character set B covers every printable ASCII character.
        "code128" => Code128::new(format!("\u{0181}{value}")).ok().map(|code| row(code.encode())),
        "code39" => Code39::new(value).ok().map(|code| row(code.encode())),
        "ean13" => EAN13::new(value).ok().map(|code| row(code.encode())),
        "ean8" => EAN8::new(value).ok().map(|code| row(code.encode())),
        "itf" => TF::interleaved(value).ok().map(|code| row(code.encode())),
        _ => None,
    }
}
