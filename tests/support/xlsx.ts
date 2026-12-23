import { strToU8, zipSync } from "fflate"

/** The XML of a text cell, for a sheet written by hand. */
export const textCell = (address: string, text: string) =>
  `<c r="${address}" t="inlineStr"><is><t>${text}</t></is></c>`

/** Cell styles of `workbook`: 1 is a date, and 2 shows a number with five digits. */
const styles = `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="00000"/></numFmts>
<cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/><xf numFmtId="164" applyNumberFormat="1"/></cellXfs>
</styleSheet>`

const relationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"

/** A minimal XLSX file whose sheets hold the given `<row>` XML, in order. */
export const workbook = (...sheets: ReadonlyArray<string>) => {
  const main = `xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"`

  const list = sheets.map(
    (_, index) => `<sheet name="S${index + 1}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`,
  )

  const targets = sheets.map(
    (_, index) =>
      `<Relationship Id="rId${index + 1}" Type="${relationships}/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`,
  )

  const files = {
    "xl/workbook.xml": strToU8(
      `<workbook ${main} xmlns:r="${relationships}"><sheets>${list.join("")}</sheets></workbook>`,
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${targets.join("")}<Relationship Id="rIdS" Type="${relationships}/styles" Target="styles.xml"/></Relationships>`,
    ),
    "xl/styles.xml": strToU8(styles),
    ...Object.fromEntries(
      sheets.map((rows, index) => [
        `xl/worksheets/sheet${index + 1}.xml`,
        strToU8(`<worksheet ${main}><sheetData>${rows}</sheetData></worksheet>`),
      ]),
    ),
  }

  // A fixed time, so the same sheets always give the same bytes.
  return zipSync(files, { mtime: new Date("2026-01-01T00:00:00") })
}

/** Rows of text cells, starting at row 1. */
export const textRows = (...rows: ReadonlyArray<ReadonlyArray<string>>) =>
  rows
    .map(
      (cells, row) =>
        `<row r="${row + 1}">${cells
          .map((text, column) => textCell(`${String.fromCharCode(65 + column)}${row + 1}`, text))
          .join("")}</row>`,
    )
    .join("")
