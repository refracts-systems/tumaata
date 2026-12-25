//! Reads the laid out pages back: where each node landed, and what a reader could not see.

use std::collections::{BTreeMap, BTreeSet};

use serde::Serialize;
use typst::foundations::Value;
use typst::introspection::{MetadataElem, Tag};
use typst::layout::{Abs, Frame, FrameItem, Point, Rect, Transform};
use typst::utils::Numeric;
use typst_layout::PagedDocument;

use crate::Problem;

/// Half a millimetre of ink may cross an edge, such as the descender of a last line.
const TOLERANCE: Abs = Abs::raw(1.5);

#[derive(Debug, Serialize)]
pub struct NodeBox {
    pub node: String,
    pub page: usize,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

pub struct Inspection {
    pub boxes: Vec<NodeBox>,
    pub problems: Vec<Problem>,
}

#[derive(Default)]
struct Inspector {
    /// The nodes that contain the item being read, outermost first.
    open: Vec<String>,
    boxes: BTreeMap<(usize, String), Rect>,
    outside: BTreeSet<(usize, String)>,
    missing: BTreeSet<(usize, String, char)>,
    problems: Vec<Problem>,
}

pub fn inspect(document: &PagedDocument) -> Inspection {
    let mut inspector = Inspector::default();
    for (index, page) in document.pages().iter().enumerate() {
        let area = Rect::from_pos_size(Point::zero(), page.frame.size());
        inspector.frame(&page.frame, Transform::identity(), index + 1, area);
    }
    let Inspector { boxes, outside, missing, mut problems, .. } = inspector;
    let node = |id: String| (!id.is_empty()).then_some(id);
    problems.extend(outside.into_iter().map(|(page, id)| Problem {
        kind: "outside_page",
        node: node(id),
        page: Some(page),
        detail: String::new(),
    }));
    problems.extend(missing.into_iter().map(|(page, id, character)| Problem {
        kind: "missing_glyph",
        node: node(id),
        page: Some(page),
        detail: character.to_string(),
    }));
    let boxes = boxes
        .into_iter()
        .map(|((page, node), rect)| NodeBox {
            node,
            page,
            x: rect.min.x.to_mm(),
            y: rect.min.y.to_mm(),
            width: rect.size().x.to_mm(),
            height: rect.size().y.to_mm(),
        })
        .collect();
    Inspection { boxes, problems }
}

impl Inspector {
    fn frame(&mut self, frame: &Frame, transform: Transform, page: usize, area: Rect) {
        for (position, item) in frame.items() {
            let at = transform.pre_concat(Transform::translate(position.x, position.y));
            match item {
                FrameItem::Tag(tag) => self.tag(tag, page),
                FrameItem::Group(group) => {
                    let inner = at.pre_concat(group.transform);
                    self.cover(page, Rect::from_pos_size(Point::zero(), group.frame.size()), inner);
                    self.frame(&group.frame, inner, page, area);
                }
                FrameItem::Text(text) => {
                    let bounds = text.bbox();
                    self.cover(page, bounds, at);
                    self.check(page, bounds, at, area);
                    for glyph in text.glyphs.iter().filter(|glyph| glyph.id == 0) {
                        let found = text.text.get(glyph.range()).and_then(|part| part.chars().next());
                        let node = self.open.last().cloned().unwrap_or_default();
                        self.missing.insert((page, node, found.unwrap_or('\u{fffd}')));
                    }
                }
                FrameItem::Shape(shape, _) => {
                    let bounds = shape.bbox(false);
                    self.cover(page, bounds, at);
                    self.check(page, bounds, at, area);
                }
                FrameItem::Image(_, size, _) => {
                    let bounds = Rect::from_pos_size(Point::zero(), *size);
                    self.cover(page, bounds, at);
                    self.check(page, bounds, at, area);
                }
                FrameItem::Link(..) => {}
            }
        }
    }

    fn tag(&mut self, tag: &Tag, page: usize) {
        let Tag::Start(content, _) = tag else { return };
        let Some(metadata) = content.to_packed::<MetadataElem>() else { return };
        let Value::Array(parts) = &metadata.value else { return };
        let part = |index| match parts.at(index, None) {
            Ok(Value::Str(text)) => Some(text.to_string()),
            _ => None,
        };
        match (part(0).as_deref(), part(1)) {
            (Some("open"), Some(node)) => self.open.push(node),
            // A node that breaks across pages closes on a later one; its name finds the right entry.
            (Some("close"), Some(node)) => {
                if let Some(index) = self.open.iter().rposition(|open| *open == node) {
                    self.open.truncate(index);
                }
            }
            (Some("overflow"), Some(node)) => self.problems.push(Problem {
                kind: "overflow",
                node: Some(node),
                page: Some(page),
                detail: String::new(),
            }),
            _ => {}
        }
    }

    fn cover(&mut self, page: usize, bounds: Rect, transform: Transform) {
        let Some(rect) = visible(bounds, transform) else { return };
        for node in &self.open {
            self.boxes
                .entry((page, node.clone()))
                .and_modify(|known| {
                    known.min = known.min.min(rect.min);
                    known.max = known.max.max(rect.max);
                })
                .or_insert(rect);
        }
    }

    fn check(&mut self, page: usize, bounds: Rect, transform: Transform, area: Rect) {
        let Some(rect) = visible(bounds, transform) else { return };
        let fits = rect.min.x >= area.min.x - TOLERANCE
            && rect.min.y >= area.min.y - TOLERANCE
            && rect.max.x <= area.max.x + TOLERANCE
            && rect.max.y <= area.max.y + TOLERANCE;
        if !fits {
            self.outside.insert((page, self.open.last().cloned().unwrap_or_default()));
        }
    }
}

/// The bounds on the page, or nothing for an item without any extent.
fn visible(bounds: Rect, transform: Transform) -> Option<Rect> {
    let (min, max) = (bounds.min, bounds.max);
    let corners = [min, Point::new(max.x, min.y), max, Point::new(min.x, max.y)]
        .map(|corner| corner.transform(transform));
    let rect = Rect::new(
        corners.into_iter().fold(corners[0], Point::min),
        corners.into_iter().fold(corners[0], Point::max),
    );
    let size = rect.size();
    (size.x.is_finite() && size.y.is_finite() && (size.x > Abs::zero() || size.y > Abs::zero()))
        .then_some(rect)
}
