export const windows = typeof window !== 'undefined' && window.workbench?.platform === 'win32'
export const modKey = windows ? 'Ctrl+' : '⌘'
export const vaultName = windows ? 'Windows 凭据管理器' : 'macOS 钥匙串'
