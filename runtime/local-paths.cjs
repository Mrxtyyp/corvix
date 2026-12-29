// 把对话交给另一个模型之前，去掉文字里的本机路径。操作记录里常有绝对路径，别的接收方用不上，也不该看到。
// dirs：[[目录, 换成什么], …]，越具体的放越前面。
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const shell = (s) => s.replace(/[^\w@%+=:,./\u0080-\uffff-]/g, '\\$&')
const decode = (s) => {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}
const flat = (s) => s.replace(/(?:%[0-9a-f]{2})+/gi, decode).replaceAll('\\', '').normalize('NFC').toLowerCase()

function create(dirs) {
  const known = dirs.filter(([d]) => typeof d === 'string' && d.length > 1)
    .flatMap(([d,to]) => /^[A-Za-z]:[\\/]/.test(d)
      ? [[d.replaceAll('/', '\\'), to], [d.replaceAll('\\', '/'), to]]
      : [[d, to]])
  // 同一个路径的几种写法：原样、网址编码、命令行转义，以及文件名的另一种 Unicode 写法。
  const rules = known.flatMap(([d, to]) => [...new Set([d, d.normalize('NFC'), d.normalize('NFD')].flatMap((x) => [x, encodeURI(x), shell(x)]))].map((x) => [new RegExp(escapeRe(x) + '(?![A-Za-z0-9_-])', 'g'), to]))
  const roots = [...new Set(known.map(([d]) => flat(d)))]
  const swap = (s) => rules.reduce((x, [re, to]) => x.replace(re, () => to), s)
  const leaks = (s) => roots.some((d) => flat(s).includes(d))
  return {
    // 一段文字：换掉认得出的；换完还有残留的那几行整行省略。
    text(s) {
      const out = swap(String(s ?? ''))
      return leaks(out) ? out.split('\n').map((l) => (leaks(l) ? '（这一行含本机路径，已省略）' : l)).join('\n') : out
    },
    // 一条命令之类要么完整要么不给的内容：换不干净就返回空。
    whole(s) {
      const out = swap(String(s ?? ''))
      return leaks(out) ? '' : out
    },
  }
}

module.exports = { create }
