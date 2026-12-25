//! The document engine of ADR-0235: Typst behind a small boundary, compiled to WebAssembly.
//!
//! The module imports nothing, so it has no clock, randomness, files, or network. It renders one
//! fixed Typst program, `document.typ`, over a resolved document that arrives as JSON. Text of a
//! tenant is therefore always data and never Typst source.

mod abi;
mod barcode;
mod boxes;
mod world;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use typst::diag::{SourceDiagnostic, Warned};
use typst::foundations::{Datetime, Smart};
use typst_layout::PagedDocument;
use typst_pdf::{PdfOptions, PdfStandard, PdfStandards, Timestamp};
use typst_svg::SvgOptions;

pub use world::Resources;
use world::EngineWorld;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderRequest {
    /// The resolved document, as `document.typ` reads it.
    pub document: Value,
    /// Identifies the document inside the PDF; the same identity gives the same bytes.
    pub identity: String,
    /// When the document was issued, as `YYYY-MM-DDTHH:MM:SS`, in UTC.
    pub issued_at: String,
}

#[derive(Debug, Serialize)]
pub struct Problem {
    pub kind: &'static str,
    /// The template node the problem belongs to, when it is known.
    pub node: Option<String>,
    pub page: Option<usize>,
    pub detail: String,
}

#[derive(Serialize)]
pub struct PageOutput {
    pub width: f64,
    pub height: f64,
    pub svg: String,
}

#[derive(Serialize)]
pub struct Preview {
    pub pages: Vec<PageOutput>,
    pub boxes: Vec<boxes::NodeBox>,
    pub problems: Vec<Problem>,
}

fn problem(kind: &'static str, detail: impl Into<String>) -> Problem {
    Problem { kind, node: None, page: None, detail: detail.into() }
}

fn diagnostics(errors: impl IntoIterator<Item = SourceDiagnostic>) -> Vec<Problem> {
    errors.into_iter().map(|error| problem("engine", error.message.as_str())).collect()
}

fn layout(resources: &Resources, document: &Value) -> Result<PagedDocument, Vec<Problem>> {
    let mut document = document.clone();
    barcode::draw(&mut document)?;
    let bytes = serde_json::to_vec(&document).map_err(|e| vec![problem("engine", e.to_string())])?;
    let world = EngineWorld::new(resources, bytes);
    let Warned { output, .. } = typst::compile::<PagedDocument>(&world);
    // Keeps what the next keystroke in the designer can reuse, and nothing older.
    comemo::evict(4);
    output.map_err(diagnostics)
}

/// Every page as SVG, where each node of the template landed, and what does not fit.
pub fn preview(resources: &Resources, request: &RenderRequest) -> Result<Preview, Vec<Problem>> {
    let document = layout(resources, &request.document)?;
    let options = SvgOptions { render_bleed: false, pretty: false };
    let found = boxes::inspect(&document);
    let pages = document
        .pages()
        .iter()
        .map(|page| PageOutput {
            width: page.frame.width().to_mm(),
            height: page.frame.height().to_mm(),
            svg: typst_svg::svg(page, &options),
        })
        .collect();
    Ok(Preview { pages, boxes: found.boxes, problems: found.problems })
}

/// The document as PDF/A-2a. A document with a layout problem is refused, never cut off.
pub fn pdf(resources: &Resources, request: &RenderRequest) -> Result<Vec<u8>, Vec<Problem>> {
    let document = layout(resources, &request.document)?;
    let problems = boxes::inspect(&document).problems;
    if !problems.is_empty() {
        return Err(problems);
    }
    let options = PdfOptions {
        ident: Smart::Custom(request.identity.clone()),
        creator: Smart::Custom(Some("tumaata".into())),
        timestamp: Some(
            timestamp(&request.issued_at).ok_or_else(|| vec![problem("engine", "issuedAt")])?,
        ),
        standards: PdfStandards::new(&[PdfStandard::A_2a])
            .map_err(|error| vec![problem("engine", error.message().as_str())])?,
        ..PdfOptions::default()
    };
    typst_pdf::pdf(&document, &options).map_err(diagnostics)
}

fn timestamp(text: &str) -> Option<Timestamp> {
    let part = |range: std::ops::Range<usize>| text.get(range)?.parse::<u8>().ok();
    let year = text.get(0..4)?.parse().ok()?;
    let datetime =
        Datetime::from_ymd_hms(year, part(5..7)?, part(8..10)?, part(11..13)?, part(14..16)?, part(17..19)?)?;
    Some(Timestamp::new_utc(datetime))
}
