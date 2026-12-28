const OFFICIAL = 'https://corvix.cc'
// 仅用于识别本机旧记录。不要把旧地址用作请求目标或断网时的后备站点。
const LEGACY = 'https://103.171.35.27:8443'

function legacyOfficial(p) {
  return p?.baseUrl === LEGACY + '/v1' && /^Corvix 官方 · [1-9]\d*$/.test(p.name)
}

// 旧版没有存来源标记。只有标准的单模型配置才能由同一账号确认换绑。
function upgradeTarget(profiles, name, model) {
  const candidates = profiles.filter(p => p.name === name && (legacyOfficial(p) || p.baseUrl === OFFICIAL + '/v1'))
  const [p] = candidates
  if (candidates.length === 1 && legacyOfficial(p) && p.model === model &&
    !p.extra?.length && !p.imageModel && !p.videoModel) return p.id
}

module.exports = { OFFICIAL, LEGACY, legacyOfficial, upgradeTarget }
