export type Layout = 'tree' | 'galaxy'
const turn = Math.PI * 2

// 沿锥面从上向下绕行，每圈逐渐容纳更多照片。稀疏时保留树冠与底部的空隙。
export function photoPosition(layout: Layout, index: number, count: number) {
  const t = count === 1 ? 0.5 : index / (count - 1)
  if (layout === 'tree') {
    const level = count <= 5 ? 0.24 + t * 0.6 : 0.12 + (Math.sqrt(1 + 8 * t) - 1) * 0.43
    return { radius: level * 3.28, y: 3.25 - level * 6.35, angle: (level - 0.12) * turn * 4.85 }
  }
  const radius = count === 1 ? 0.75 : 0.75 + Math.sqrt(t) * (count < 20 ? 3.95 : 4.45)
  return { radius, y: 0.25 * Math.sin(index * 3.8), angle: radius * 0.94 + ((index % 3) * turn) / 3 }
}
