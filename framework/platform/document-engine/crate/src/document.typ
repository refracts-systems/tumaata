// Lays out one resolved document (ADR-0235). The document arrives as data: every text, number, and
// path below comes from `document.json`, and none of it is ever evaluated as markup or code.

#let doc = json("document.json")
#let mm(value) = value * 1mm

// Marks where a node starts and ends, so that the designer can find it on the page.
#let traced(id, body) = {
  metadata(("open", id))
  body
  metadata(("close", id))
}

#let side(edge) = if edge == none { none } else {
  stroke(
    paint: rgb(edge.color),
    thickness: edge.width * 1pt,
    dash: if edge.dash == "solid" { none } else { edge.dash },
  )
}

#let sides(box) = {
  let border = box.at("border", default: none)
  if border == none { none } else {
    (
      top: side(border.at("top", default: none)),
      right: side(border.at("right", default: none)),
      bottom: side(border.at("bottom", default: none)),
      left: side(border.at("left", default: none)),
    )
  }
}

#let insets(box) = {
  let padding = box.at("padding", default: none)
  if padding == none { 0pt } else {
    (
      top: mm(padding.top),
      right: mm(padding.right),
      bottom: mm(padding.bottom),
      left: mm(padding.left),
    )
  }
}

#let fill-of(box) = {
  let fill = box.at("fill", default: none)
  if fill == none { none } else { rgb(fill) }
}

// Text -------------------------------------------------------------------------------------------

#let fonts = (sans: "Noto Sans", serif: "Noto Serif", mono: "Noto Sans Mono")

#let run-text(run) = {
  let body = if run.at("page", default: none) == "number" {
    context str(here().page())
  } else if run.at("page", default: none) == "total" {
    context str(counter(page).final().first())
  } else {
    // A line break the author typed stays one.
    run.text.split("\n").map(line => text(line)).join(linebreak())
  }
  if run.at("bold", default: false) { body = text(weight: "bold", body) }
  if run.at("italic", default: false) { body = text(style: "italic", body) }
  if run.at("underline", default: false) { body = underline(body) }
  if run.at("color", default: none) != none { body = text(fill: rgb(run.color), body) }
  body
}

#let styled(style, body) = {
  let across = (start: left, center: center, end: right, justify: left).at(style.align)
  set text(
    font: fonts.at(style.font),
    size: style.size * 1pt,
    weight: if style.bold { "bold" } else { "regular" },
    style: if style.italic { "italic" } else { "normal" },
    fill: rgb(style.color),
    tracking: style.tracking * 1pt,
    hyphenate: false,
    // A line is as high as its line height, with the capitals in the middle of it.
    top-edge: (style.lineHeight / 2 + 0.35) * 1em,
    bottom-edge: -(style.lineHeight / 2 - 0.35) * 1em,
  )
  set par(leading: 0pt, justify: style.align == "justify")
  align(across, body)
}

#let runs(items, style) = styled(style, items.map(run-text).join())

// Nodes ------------------------------------------------------------------------------------------

#let barcode(node) = {
  let rows = node.modules
  let columns = rows.first().len()
  let dark = rgb("#000000")
  // Runs of equal modules become one rectangle, so that no hairline shows between them.
  let paint(width, height) = {
    let cell-width = width / columns
    let cell-height = height / rows.len()
    for (y, row) in rows.enumerate() {
      let x = 0
      for part in row.matches(regex("0+|1+")) {
        let length = part.end - part.start
        if part.text.starts-with("1") {
          place(
            top + left,
            dx: part.start * cell-width,
            dy: y * cell-height,
            rect(width: length * cell-width, height: cell-height, fill: dark, stroke: none),
          )
        }
      }
    }
  }
  let caption = node.at("caption", default: none)
  let width = mm(node.wide)
  let height = mm(node.high)
  pdf.artifact(box(width: width, height: height, paint(width, height)))
  if caption != none { linebreak(); runs(((text: caption),), node.style) }
}

#let picture(node) = {
  if node.image == none {
    box(width: mm(node.wide), height: mm(node.high))
  } else {
    box(image(
      "images/" + node.image,
      width: mm(node.wide),
      height: mm(node.high),
      fit: node.fit,
      alt: node.alt,
    ))
  }
}

#let captioned(node) = {
  let label = runs(node.label, node.labelStyle)
  let value = runs(node.value, node.style)
  if node.labelAt == "start" {
    grid(columns: (mm(node.labelWidth), 1fr), column-gutter: 2mm, label, value)
  } else if node.labelAt == "top" {
    stack(spacing: 0.4mm, label, value)
  } else { value }
}

#let signature(node) = block(breakable: false, width: 100%, {
  runs(node.role, node.style)
  v(mm(node.space))
  block(above: 0pt, below: 0pt, line(length: 100%, stroke: 0.5pt))
  v(1mm)
  runs(node.name, node.style)
})

#let decimal-text(value, format) = {
  // Grouped as the resolver groups it: the separators arrive with the format.
  let negative = value < decimal("0")
  let parts = str(calc.abs(calc.round(value, digits: format.decimals))).split(".")
  let whole = parts.first()
  let groups = ()
  while whole.len() > 3 {
    groups.insert(0, whole.slice(-3))
    whole = whole.slice(0, -3)
  }
  groups.insert(0, whole)
  let fraction = parts.at(1, default: "")
  while fraction.len() < format.decimals { fraction += "0" }
  let digits = groups.join(format.group)
  if format.decimals > 0 { digits += format.decimal + fraction }
  format.prefix + (if negative { "-" } else { "" }) + digits + format.suffix
}

// The last row before this place, with what the rows up to it add up to; none before the first.
#let reached(node) = state("rows " + node.instance, none)

// What the rows on the pages before this one add up to; exact, with `decimal`. Nothing on the first
// page, which has nothing to bring forward, and nothing after the last row.
#let carried(node, side, last) = context {
  let row = reached(node).get()
  if row != none and row.index < last {
    let label = node.carry.at(side)
    grid(
      columns: (1fr, auto),
      runs(((text: label),), node.carry.style),
      runs(((text: decimal-text(row.sum, node.carry.format)),), node.carry.style),
    )
  }
}

#let across(style) = (start: left, center: center, end: right, justify: left).at(style.align)

#let data-table(node) = {
  let count = node.columns.len()
  let line = side(node.lines.stroke)
  let cell-inset = (x: mm(node.cellPadding.x), y: mm(node.cellPadding.y))
  let header = ()
  if node.header {
    header += node.columns.map(column => table.cell(
      fill: fill-of(node.headerBox),
      stroke: (top: line, bottom: line),
      runs(column.header, column.headerStyle),
    ))
  }
  let carry = node.at("carry", default: none)
  // Without padding, so that the first page, which has nothing to bring forward, shows no gap.
  let carry-row(side) = table.cell(
    colspan: count,
    inset: (x: mm(node.cellPadding.x), y: 0pt),
    carried(node, side, node.rows.filter(row => row.at("carry", default: none) != none).len()),
  )
  if carry != none { header.push(carry-row("brought")) }
  let body = ()
  let striped = 0
  let carrying = 0
  let sum = decimal("0")
  for row in node.rows {
    let kind = row.kind
    if kind == "row" {
      let paint = if node.stripe != none and calc.odd(striped) { rgb(node.stripe) } else { none }
      striped += 1
      let under = if node.lines.kind == "none" or row.at("note", default: none) != none { none } else { line }
      let brings = row.at("carry", default: none) != none
      if brings {
        carrying += 1
        sum += decimal(row.carry)
      }
      let reach = (index: carrying, sum: sum)
      for (index, cell) in row.cells.enumerate() {
        body.push(table.cell(
          fill: paint,
          stroke: (bottom: under),
          breakable: node.splitRows,
          {
            if index == 0 and brings { reached(node).update(reach) }
            runs(cell, node.columns.at(index).style)
          },
        ))
      }
      if row.at("note", default: none) != none {
        body.push(table.cell(
          colspan: count,
          fill: paint,
          stroke: (bottom: line),
          breakable: node.splitRows,
          inset: (x: mm(node.cellPadding.x), top: 0pt, bottom: mm(node.cellPadding.y)),
          runs(row.note, node.noteStyle),
        ))
      }
    } else if kind == "group" {
      body.push(table.cell(colspan: count, breakable: false, runs(row.label, node.groupStyle)))
    } else {
      // A subtotal or a total: a label over the leading columns and one amount at the end.
      body.push(table.cell(
        colspan: count - 1,
        align: right,
        breakable: false,
        stroke: (top: line),
        runs(row.label, node.totalStyle + (align: "end")),
      ))
      body.push(table.cell(
        breakable: false,
        stroke: (top: line),
        runs(row.value, node.totalStyle + (align: "end")),
      ))
    }
  }
  if node.rows.len() == 0 {
    body.push(table.cell(colspan: count, runs(node.empty, node.noteStyle)))
  }
  let vertical = if node.lines.kind == "all" { line } else { none }
  table(
    columns: node.columns.map(column => if column.width.unit == "mm" {
      mm(column.width.value)
    } else if column.width.unit == "share" { column.width.value * 1fr } else { auto }),
    inset: cell-inset,
    align: (x, _) => if x < count { across(node.columns.at(x).style) + top } else { top },
    stroke: (x, _) => (left: vertical, right: vertical),
    ..if header.len() > 0 { (table.header(repeat: node.repeatHeader, ..header),) },
    ..body,
    ..if carry != none { (table.footer(carry-row("forward")),) },
  )
}

#let decorated(node, body, width: auto, height: auto) = {
  let shape = node.at("box", default: (:))
  if shape == none { shape = (:) }
  block(
    width: width,
    height: height,
    breakable: not node.at("keep", default: false) and height == auto,
    sticky: node.at("keepWithNext", default: false),
    fill: fill-of(shape),
    stroke: sides(shape),
    radius: mm(shape.at("radius", default: 0)),
    inset: insets(shape),
    above: 0pt,
    below: 0pt,
    body,
  )
}

// A node with a fixed place. Content taller than its frame is reported, never cut off silently.
#let positioned(node, render) = {
  let at = node.at
  let body = traced(node.id, render(node))
  let frame = if at.height == none {
    decorated(node, body, width: mm(at.width))
  } else {
    decorated(node, width: mm(at.width), height: mm(at.height), layout(size => {
      let needed = measure(width: size.width, body).height
      if needed > size.height + 0.5pt { metadata(("overflow", node.id)) }
      let vertical = (top: top, middle: horizon, bottom: bottom).at(at.vertical)
      align(vertical, body)
    }))
  }
  let turned = if at.rotate == 0 { frame } else { rotate(at.rotate * 1deg, reflow: false, frame) }
  place(top + left, dx: mm(at.x), dy: mm(at.y), turned)
}

#let flowed(nodes, gap, render) = {
  let first = true
  for node in nodes {
    if node.at("breakBefore", default: false) and not first { pagebreak(weak: true) }
    if not first and gap > 0 { v(mm(gap), weak: true) }
    if node.at("above", default: 0) > 0 { v(mm(node.above), weak: false) }
    decorated(node, traced(node.id, render(node)), width: 100%)
    if node.at("below", default: 0) > 0 { v(mm(node.below), weak: false) }
    first = false
  }
}

#let render(node) = {
  let kind = node.kind
  if kind == "text" { runs(node.runs, node.style) } else if kind == "field" {
    captioned(node)
  } else if kind == "image" {
    align((start: left, center: center, end: right).at(node.align), picture(node))
  } else if kind == "barcode" {
    align((start: left, center: center, end: right).at(node.align), barcode(node))
  } else if kind == "line" {
    pdf.artifact(if node.vertical { line(angle: 90deg, length: 100%, stroke: side(node.stroke)) } else {
      line(length: 100%, stroke: side(node.stroke))
    })
  } else if kind == "ellipse" {
    pdf.artifact(ellipse(width: 100%, height: 100%, fill: fill-of(node), stroke: side(node.stroke)))
  } else if kind == "space" { v(mm(node.height)) } else if kind == "page_break" {
    pagebreak(weak: true)
  } else if kind == "signature" { signature(node) } else if kind == "table" { data-table(node) } else if (
    kind == "group"
  ) {
    let children = node.children
    if node.layout == "flow" { flowed(children, node.gap, render) } else if node.layout == "columns" {
      columns(node.columns, gutter: mm(node.gap), flowed(children, node.rowGap, render))
    } else if node.layout == "row" {
      grid(
        columns: children.map(child => {
          let width = child.at("width", default: none)
          if width == none { 1fr } else if width.unit == "mm" { mm(width.value) } else if (
            width.unit == "share"
          ) { width.value * 1fr } else { auto }
        }),
        column-gutter: mm(node.gap),
        ..children.map(child => decorated(child, traced(child.id, render(child)), width: 100%)),
      )
    } else {
      block(width: 100%, height: mm(node.height), for child in children { positioned(child, render) })
    }
  }
}

// Pages ------------------------------------------------------------------------------------------

#set document(title: doc.title, author: doc.author, date: auto)
#set text(lang: doc.language, font: fonts.sans, size: 10pt, fallback: true)

// Which master pages a page shows, from its place in its section.
#let shows(on, page, first, last) = {
  on == "all" or (on == "first" and page == first) or (on == "rest" and page > first) or (
    on == "last" and page == last
  ) or (on == "not_last" and page < last) or (on == "odd" and calc.odd(page - first + 1)) or (
    on == "even" and calc.even(page - first + 1)
  )
}

#let masters(section, index) = context {
  let page = here().page()
  let edge(name) = query(metadata.where(value: (name, index))).first().location().page()
  let first = edge("section-start")
  let last = edge("section-end")
  for master in section.masters {
    if shows(master.on, page, first, last) {
      for node in master.children { positioned(node, render) }
    }
  }
}

// The status of the document, from its owner; no template can leave it out.
#let mark = if doc.mark != none {
  place(center + horizon, rotate(-45deg, reflow: false, text(
    font: fonts.sans,
    size: 72pt,
    weight: "bold",
    fill: rgb("#9a9a9a").transparentize(65%),
    doc.mark,
  )))
}

#for (index, section) in doc.sections.enumerate() {
  let size = section.page
  page(
    width: mm(size.width),
    height: if size.height == none { auto } else { mm(size.height) },
    margin: (
      top: mm(size.margin.top),
      right: mm(size.margin.right),
      bottom: mm(size.margin.bottom),
      left: mm(size.margin.left),
    ),
    header: none,
    footer: none,
    background: masters(section, index),
    foreground: mark,
    {
      metadata(("section-start", index))
      // The first page may start lower, for a letterhead that later pages do not repeat.
      if size.firstTop > 0 { v(mm(size.firstTop)) }
      flowed(section.children, section.gap, render)
      metadata(("section-end", index))
    },
  )
}
