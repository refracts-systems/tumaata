import { formatSignedMinor, requireExactMajorToMinor } from "../../../foundation/mod.ts"

export const minor = (value: string) => requireExactMajorToMinor(value, 2)
export const normalize = (value: string) => formatSignedMinor(minor(value), 2)
