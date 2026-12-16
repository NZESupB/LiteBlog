import type { Media } from '../../../lib/types'

export const batchSize = 36

export function captureGallery(images: Media[], source: HTMLButtonElement) {
  const grid = source.closest('.page-motion')!
  const tiles = [...grid.querySelectorAll<HTMLElement>('.gallery-photo')]
  const edge = Math.max(0, source.getBoundingClientRect().bottom)
  const index = Math.max(
    0,
    tiles.findIndex((tile) => tile.getBoundingClientRect().bottom > edge),
  )
  const anchor = tiles[index]
  const offset = anchor?.getBoundingClientRect().top ?? 0
  const width = window.innerWidth
  const photos = images.filter((image) => image.type === 'image')
  const before = images.slice(0, index).filter((image) => image.type === 'image').length
  return {
    photos,
    start: Math.floor(Math.min(before, Math.max(0, photos.length - 1)) / batchSize) * batchSize,
    source,
    restore() {
      if (!grid.isConnected || !anchor) return
      const current = anchor.isConnected
        ? anchor
        : tiles.slice(index + 1).find((node) => node.isConnected) ||
          tiles
            .slice(0, index)
            .reverse()
            .find((node) => node.isConnected)
      if (!current) return
      const top = current.getBoundingClientRect().top
      const desired =
        width === window.innerWidth
          ? offset
          : Math.max(source.getBoundingClientRect().bottom, Math.min(offset, window.innerHeight - 96))
      window.scrollBy({ top: top - desired, behavior: 'instant' })
    },
  }
}
