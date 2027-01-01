// Reads source code with the parser of TypeScript 7, the version that also checks the types
// (ADR-0087). Its API runs the native program beside this process, so one connection is opened on the
// first file and serves every later one. Nodes are ordinary objects here and stay readable after that.
import { API } from "@typescript/native/sync"
import type { Node } from "@typescript/native/ast"
import * as is from "@typescript/native/ast/is"

export * from "@typescript/native/ast"

export * from "@typescript/native/ast/is"

let connection: API | undefined

const connect = () => (connection ??= new API())

/** The syntax tree of a file. It says nothing about types, and a mistake in the code is not an error. */
export const parseSource = (path: string, source: string) => {
  const parsed = connect().createSourceFile(path, source)

  try {
    return parsed.sourceFile
  } finally {
    parsed.dispose()
  }
}

/** The text between the quotes of a string, or of one part of a template string. */
export const stringText = (node: Node): string | undefined =>
  is.isStringLiteral(node) ||
  is.isNoSubstitutionTemplateLiteral(node) ||
  is.isTemplateHead(node) ||
  is.isTemplateMiddle(node) ||
  is.isTemplateTail(node)
    ? node.text
    : undefined

/** What the parser refuses in a file, in words. A wrong type is not among it. */
export const syntaxMistakes = (path: string, source: string): readonly string[] =>
  (
    connect().transpileModule(source, { fileName: path, reportDiagnostics: true }).diagnostics ?? []
  ).map(({ text }) => text)
