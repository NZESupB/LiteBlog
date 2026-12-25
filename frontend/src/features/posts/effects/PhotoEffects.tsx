import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, ChevronLeft, ChevronRight, Orbit, Pause, RotateCw, TreePine } from 'lucide-react'
import { createDialog } from '../../../native/ui/dialog.js'
import { closeLightbox, openLightbox } from '../../../native/lightbox.js'
import { batchSize, type captureGallery } from './gallery'
import type { Layout, Scene } from './scene'
import './effects.css'

type Session = ReturnType<typeof captureGallery>

export function PhotoEffects({ session, onClose }: { session: Session; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const scene = useRef<Scene | null>(null)
  const [layout, setLayout] = useState<Layout>('tree')
  const [start, setStart] = useState(session.start)
  const [spinning, setSpinning] = useState(() => !matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [reduced, setReduced] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(0)
  const total = session.photos.length
  const end = Math.min(total, start + batchSize)

  useLayoutEffect(() => {
    const modal = createDialog(dialog.current!, { closeOnBackdrop: false, onRequestClose: onClose })
    modal.open({ source: session.source })
    const motion = matchMedia('(prefers-reduced-motion: reduce)')
    const change = () => {
      setReduced(motion.matches)
      if (motion.matches) scene.current?.spin(false)
    }
    motion.addEventListener('change', change)
    return () => {
      motion.removeEventListener('change', change)
      void closeLightbox(true)
      modal.dispose({ restoreFocus: true })
      session.restore()
    }
  }, [session, onClose])

  useEffect(() => {
    let active = true
    const autoSpin = !matchMedia('(prefers-reduced-motion: reduce)').matches
    setError('')
    setReady(false)
    setFailed(0)
    setSpinning(autoSpin)
    const fail = (message: string) => {
      if (!active) return
      scene.current?.dispose()
      scene.current = null
      setReady(false)
      setError(message)
    }
    void import('./scene').then(
      (module) => {
        if (!active) return
        try {
          scene.current = module.createScene(
            host.current!,
            {
              fail,
              failed: setFailed,
              spinning: setSpinning,
              preview: (items, index, context) =>
                openLightbox(items, index, context.canvas, {
                  motionPreset: 'effects',
                  getOriginRect: context.getOriginRect,
                  onOpenStart: context.onOpenStart,
                  onOpenSettled: context.onOpenSettled,
                  onCloseStart: context.onCloseStart,
                  onCloseFinish: context.onCloseFinish,
                }),
            },
            { autoSpin },
          )
          setReady(true)
        } catch (reason) {
          fail(`无法开启照片特效。${reason instanceof Error ? reason.message : String(reason)}`)
        }
      },
      () => fail('特效组件加载失败，请检查网络后重试。'),
    )
    return () => {
      active = false
      scene.current?.dispose()
      scene.current = null
    }
  }, [attempt])
  useEffect(() => {
    if (ready) scene.current?.switchLayout(layout)
  }, [ready, layout])
  useEffect(() => {
    if (ready) scene.current?.show(session.photos.slice(start, end))
  }, [ready, session, start, end])

  return createPortal(
    <dialog ref={dialog} aria-label="照片特效" className="photo-effects" data-layout={layout}>
      <div className="effects-header">
        <button type="button" className="effects-island-btn" onClick={onClose}>
          <ArrowLeft />
          <span>返回相册</span>
        </button>
        <div className="effects-tabs" role="group" aria-label="特效切换">
          <button type="button" aria-pressed={layout === 'tree'} onClick={() => setLayout('tree')}>
            <TreePine />
            <span>圣诞树</span>
          </button>
          <button type="button" aria-pressed={layout === 'galaxy'} onClick={() => setLayout('galaxy')}>
            <Orbit />
            <span>星河</span>
          </button>
        </div>
        <span className="effects-count">{total} 张照片</span>
      </div>
      <div className="effects-stage" ref={host} />
      {!ready && (
        <div className={`effects-message${error ? ' is-error' : ''}`} role={error ? 'alert' : 'status'}>
          <div className="effects-message-row">
            {!error && <span className="pulse-dot" aria-hidden="true" />}
            <span>{error || '正在加载照片特效…'}</span>
          </div>
          {error && (
            <button type="button" onClick={() => setAttempt(attempt + 1)}>
              重试
            </button>
          )}
        </div>
      )}
      {ready && (
        <div className="effects-footer">
          <span className="effects-hint">左右拖动旋转 · 轻点照片预览</span>
          <div className="effects-pages" aria-live="polite">
            {total > batchSize ? (
              <>
                <button
                  type="button"
                  aria-label="上一组"
                  disabled={!start}
                  onClick={() => setStart(start - batchSize)}
                >
                  <ChevronLeft />
                </button>
                <span>
                  {start + 1}–{end} / {total}
                </span>
                <button
                  type="button"
                  aria-label="下一组"
                  disabled={end === total}
                  onClick={() => setStart(end)}
                >
                  <ChevronRight />
                </button>
              </>
            ) : (
              <span className="effects-mobile-count">{total} 张照片</span>
            )}
          </div>
          {reduced ? (
            <span className="effects-reduced-badge">已减少动态效果</span>
          ) : (
            <button type="button" aria-pressed={spinning} onClick={() => scene.current?.spin(!spinning)}>
              {spinning ? <Pause /> : <RotateCw />}
              <span>{spinning ? '暂停旋转' : '自动旋转'}</span>
            </button>
          )}
          {failed > 0 && (
            <button type="button" className="effects-retry" onClick={() => scene.current?.retry()}>
              {failed} 张加载失败 · 重试
            </button>
          )}
        </div>
      )}
    </dialog>,
    document.body,
  )
}
