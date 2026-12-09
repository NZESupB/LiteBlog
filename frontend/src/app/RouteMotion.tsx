import { useLayoutEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'
import { createViewScope } from '../native/views/scope.js'
import {
  enterPrimaryTabView,
  enterSettingsView,
  primaryTabTransition,
  settingsTransition,
} from '../native/ui/settings-motion.js'

// 路由过渡统一入口：主标签（时间轴 <-> 相册）走方向感淡入轻位移，
// 设置页仍沿用既有的层级过渡，其余路由不补播。
export function RouteMotion() {
  const location = useLocation()
  const previous = useRef(location.pathname)
  useLayoutEffect(() => {
    const from = previous.current
    previous.current = location.pathname
    const fromHash = `#${from}`,
      toHash = `#${location.pathname}`
    const view = document.querySelector<HTMLElement>('.page-motion')
    if (view) {
      const scope = createViewScope()
      void enterPrimaryTabView(view, scope, primaryTabTransition(fromHash, toHash))
      return () => scope.dispose()
    }
    const node = document.querySelector<HTMLElement>('.settings-page, .account-page')
    if (!node) return
    const scope = createViewScope()
    void enterSettingsView(node, scope, settingsTransition(fromHash, toHash))
    return () => scope.dispose()
  }, [location.pathname])
  return null
}
