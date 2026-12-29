// 仅在 CI 的一次性账户里，用已安装的画布模块创建与重读样本，不启动模型。
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted')
assert.equal(process.env.GITHUB_ACTIONS, 'true')
assert.equal(process.platform, 'win32')
const root = path.join(process.env.LOCALAPPDATA,'Corvix','local')
const runtime = path.join(process.env.LOCALAPPDATA,'Programs','Corvix','resources','app','runtime')
const store = require(path.join(runtime,'canvas-store.cjs')).create({ root, exposes: () => false })
const title = '安装升级回归'
const text = '这张卡片需要在卸载时保留。'
let id = process.argv[2]
if (!id) {
  assert.equal(store.list().length,0)
  id = store.make(title)
  store.save(id,1,{ title, cards:[{ id:'a',kind:'text',x:0,y:0,w:180,text }], edges:[] })
}
const doc = store.doc(id)
assert.equal(doc.title,title)
assert.equal(doc.cards[0].text,text)
assert.equal(store.list()[0].id,id)
assert.ok(fs.existsSync(path.join(root,'canvases',id,'canvas.json')))
console.log(id)
