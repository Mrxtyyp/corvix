import { useState, type ClipboardEvent } from 'react'

// 画布会自动保存变更。先算选区替换后的长度，避免浏览器按 maxLength 截去一部分再保存。
export function useCanvasPasteLimit() {
  const [notice, setNotice] = useState('')
  const clear = () => setNotice('')
  function onPaste(e: ClipboardEvent) {
    const field = e.target
    const title = field instanceof HTMLInputElement && field.classList.contains('cv-title')
    if (!title && !(field instanceof HTMLTextAreaElement)) return
    if (field.readOnly || field.disabled || field.maxLength < 0 || e.defaultPrevented || document.querySelector('dialog[open]')) return
    if ([...e.clipboardData.files].some((file) => file.type.startsWith('image/'))) return
    const text = e.clipboardData.getData('text/plain')
    const size = title ? text.replace(/[\r\n]/g, '').length : text.replace(/\r\n?/g, '\n').length
    const kept = field.value.length - ((field.selectionEnd ?? 0) - (field.selectionStart ?? 0))
    if (kept + size <= field.maxLength) return clear()
    e.preventDefault()
    setNotice('粘贴后将超过 ' + field.maxLength + ' 个字符，已保留原文。请缩短后再粘贴。')
  }
  return { notice, onPaste, clear }
}
