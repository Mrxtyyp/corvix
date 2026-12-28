const OFFICIAL = 'https://corvix.cc'
// 仅用于识别本机旧记录。不要把旧地址用作请求目标或断网时的后备站点。
const LEGACY = 'https://103.171.35.27:8443'

// 按 URL 语义识别官网根路径，协议大小写、默认端口及路径规范化不应改变判断。
function modelEndpoint(baseUrl, origin) {
  if (typeof baseUrl !== 'string' || !URL.canParse(baseUrl)) return false
  const url = new URL(baseUrl)
  return url.origin === origin && url.pathname.replace(/\/+$/, '') === '/v1' &&
    !url.username && !url.password && !url.search && !url.hash
}

function legacyOfficial(p) {
  return /^Corvix 官方 · [1-9]\d*$/.test(p?.name) && modelEndpoint(p.baseUrl, LEGACY)
}

// 旧版没有存来源标记。只有标准的单模型配置才能由同一账号确认换绑。
function upgradeTarget(profiles, name, model) {
  const candidates = profiles.filter(p => p.name === name && (legacyOfficial(p) || modelEndpoint(p.baseUrl, OFFICIAL)))
  const [p] = candidates
  if (candidates.length === 1 && legacyOfficial(p) && p.model === model &&
    !p.extra?.length && !p.imageModel && !p.videoModel) return p.id
}

module.exports = { OFFICIAL, LEGACY, modelEndpoint, legacyOfficial, upgradeTarget }
