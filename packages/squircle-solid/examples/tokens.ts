import tokens from "../../../docs/design/tumaata/tokens.json"

// The page reads the design tokens themselves, so it cannot drift from them.
const { light, dark } = tokens.color

const kebab = (name: string) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)

const variables = (colors: Readonly<Record<string, unknown>>) =>
  Object.entries(colors)
    .filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[0] !== "note")
    .map(([name, value]) => `--${kebab(name)}:${value};`)
    .join("")

const shadows = (shadow: { readonly surface: string; readonly control: string }) =>
  `--shadow-surface:${shadow.surface};--shadow-control:${shadow.control};`

const { late } = dark.status

export function useTokens() {
  const style = document.createElement("style")
  style.textContent = `
    :root{color-scheme:light;${variables(light)}${shadows(tokens.shadow)}}
    :root[data-theme="dark"]{color-scheme:dark;${variables(dark)}${shadows(dark.shadow)}--late:${late[1]}}`
  document.head.append(style)
}
