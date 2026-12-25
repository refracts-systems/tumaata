/** Reads the kind and size of a PNG or JPEG from its header, without decoding any pixel. */

export const maxImageBytes = 512_000
export const maxImageSide = 4000

export interface ImageHeader {
  readonly extension: "png" | "jpg"
  readonly width: number
  readonly height: number
}

const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

/** The markers that start a frame, which states the size. C4, C8, and CC are something else. */
const isFrameMarker = (marker: number) =>
  marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)

const jpegHeader = (view: DataView): ImageHeader | undefined => {
  let offset = 2

  while (offset + 9 <= view.byteLength) {
    if (view.getUint8(offset) !== 0xff) return undefined
    const marker = view.getUint8(offset + 1)

    if (isFrameMarker(marker)) {
      return {
        extension: "jpg",
        height: view.getUint16(offset + 5),
        width: view.getUint16(offset + 7),
      }
    }

    offset += 2 + view.getUint16(offset + 2)
  }

  return undefined
}

export const readImageHeader = (bytes: Uint8Array): ImageHeader | undefined => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  if (bytes.length >= 24 && pngSignature.every((byte, index) => bytes[index] === byte)) {
    return { extension: "png", width: view.getUint32(16), height: view.getUint32(20) }
  }

  return bytes[0] === 0xff && bytes[1] === 0xd8 ? jpegHeader(view) : undefined
}
