// 同一页面同一时刻只允许一条评论处于就地编辑态。时间轴上每篇动态各自渲染一个评论区实例，
// 各实例只维护自己的编辑状态会让两篇动态同时展开编辑框，所以编辑对象要按页面协调。
const editors = new Map()

export function registerCommentsEditor(owner, cancel) {
  editors.set(owner, cancel)
  return () => {
    editors.delete(owner)
  }
}

// 新开的编辑会话认领整个页面：其余评论区立即收起自己的编辑框与未提交草稿（与 EX-14 一致）。
export function claimCommentsEditing(owner) {
  for (const [key, cancel] of [...editors]) if (key !== owner) cancel()
}
