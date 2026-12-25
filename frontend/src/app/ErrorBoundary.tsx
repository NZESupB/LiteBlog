import { Component, type ErrorInfo, type ReactNode } from 'react'
import { AlertTriangle } from 'lucide-react'

export class ErrorBoundary extends Component<{ children: ReactNode }, { error: string }> {
  state = { error: '' }
  static getDerivedStateFromError(error: Error) {
    return { error: error.message }
  }
  componentDidCatch(_error: Error, _info: ErrorInfo) {
    /* 错误正文展示在可恢复界面，不输出用户内容。 */
  }
  render() {
    if (this.state.error)
      return (
        <main className="container" data-track="reading">
          <section className="error-fallback-card">
            <span className="error-fallback-icon" aria-hidden="true">
              <AlertTriangle className="icon" />
            </span>
            <h1>页面暂时无法打开</h1>
            <p className="error-fallback-message" role="alert">
              {this.state.error}
            </p>
            <p className="error-fallback-note">未发布草稿仍保存在此浏览器。</p>
            <div className="error-fallback-actions">
              <button type="button" className="btn" onClick={() => location.reload()}>
                重新加载
              </button>
            </div>
          </section>
        </main>
      )
    return this.props.children
  }
}
