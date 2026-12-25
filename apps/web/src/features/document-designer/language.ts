import { createContext, createSignal, useContext } from "solid-js"
import type { LocalizedText } from "../../../../../framework/foundation/document-template/mod.ts"
import { type InterfaceLanguage, type WordName, words } from "./words.ts"

/** The interface language of the designer. A document has its own language. */
export interface Speech {
  readonly language: () => InterfaceLanguage
  readonly change: (language: InterfaceLanguage) => void
  /** An interface text by its name. */
  readonly t: (name: WordName) => string
  /** A text that carries its own languages, such as the label of a field. */
  readonly say: (text: LocalizedText) => string
}

export const createSpeech = (): Speech => {
  const [language, change] = createSignal<InterfaceLanguage>("id")
  const say = (text: LocalizedText) => (language() === "en" ? (text.en ?? text.id) : text.id)

  return { language, change, say, t: (name) => say(words[name]) }
}

export const SpeechContext = createContext<Speech>()

export const useSpeech = () => useContext(SpeechContext)
