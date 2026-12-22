// 某一块显示出错时只影响这一块，不让整个窗口变空白。换任务、换页签后会重新尝试。
import { Component, type ReactNode } from 'react'
export class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="pane-body">
        <p className="conflict">这一块没能显示出来。任务和数据不受影响，可以切换到别的页签或任务。</p>
        <button onClick={() => this.setState({ failed: false })}>再试一次</button>
      </div>
    )
  }
}
