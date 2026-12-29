import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
const require = createRequire(import.meta.url)
const windows = process.platform === 'win32'
const base = t => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'Corvix test 中文-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
  return dir
}

test('接力时同一 Windows 路径的反斜杠、正斜杠和 URL 编码都要遮蔽', () => {
  const special = require('../runtime/local-paths.cjs').create([['C:\\Users\\Dev(1)\\项目', '工作树']])
  const mixed = 'c:\\Users\\Dev\\(1\\)/项目/a.ts'
  assert.equal(special.whole(mixed),'')
  assert.doesNotMatch(special.text(mixed), /Users|项目/i)
  const local = require('../runtime/local-paths.cjs').create([['C:\\Users\\Dev Name\\项目', '工作树']])
  for (const file of ['C:\\Users\\Dev Name\\项目','C:/Users/Dev Name/项目','C:\\Users\\Dev Name/项目','C:\\Users/Dev%20Name\\项目','file:///C:/Users/Dev%20Name/项目']) {
    assert.doesNotMatch(local.text(file + '/main.ts'), /users|项目/i)
  }
})

test('切换系统不应让 Windows 查到 macOS 的 DMG', async t => {
  const root = base(t)
  const { desktop, preferences } = require('../runtime/updates.cjs')
  preferences(root).save({channel:'beta',auto:true})
  let sent = 0
  const api = desktop({root, bundle:null, platform:'win32', windowsBuild:'200.5.19', version:'0.2.0-beta.1', notify(){},
    request:async()=>{sent++; return Response.json({available:false})}})
  t.after(()=>api.close())
  await api.action('check')
  assert.equal(sent,0)
  assert.equal(api.view().canInstall,false)
  assert.equal(api.view().auto,false)
  assert.equal(api.view().build,'200.5.19')
})

test('Windows 本地数据和工作树的路径不能指向共享、设备或备用数据流', () => {
  const { localDrive, safeWindowsPath } = require('../runtime/platform.cjs')
  assert.ok(localDrive('C:\\Users\\开发 人员'))
  for (const p of ['\\\\server\\app', '\\\\?\\C:\\app', 'C:relative', 'x', 'D:\\']) assert.ok(!localDrive(p),p)
  for (const p of ['sub/a:b','file.txt:stream','aux.c','x\\CON','foo.','a /test','NUL','LPT1.txt','..\\lost']) {
    assert.ok(!safeWindowsPath(p),p)
  }
  assert.ok(safeWindowsPath('demo/中文 空格.md'))
  for (const p of ['src/', 'src\\']) assert.ok(safeWindowsPath(p))
  assert.ok(localDrive('C:\\Program Files\\Git\\cmd\\'))
})

test('用户数据独立于安装目录，接续数据库和画布，不接受更换的标记', t => {
  const root = base(t)
  const home = path.join(root,'home')
  fs.mkdirSync(home)
  const {locations} = require('../runtime/install-data.cjs')
  const args = {home, packaged:true,parent:root,localAppData:path.join(home,'AppData','Local')}
  if (windows) fs.mkdirSync(args.localAppData,{recursive:true})
  const first = locations(args)
  if(windows) {
    const lower = args.localAppData.toLowerCase() + path.sep
    assert.equal(locations({...args,localAppData:lower}).root,first.root)
    const {findTool} = require('../runtime/platform.cjs')
    const exe = path.join(home,'fixture.exe')
    fs.writeFileSync(exe,'offline')
    assert.equal(findTool('fixture','.;"' + home + path.sep + '"'),exe)
    assert.equal(findTool('fixture','.;"' + home),undefined)
    const nested = path.join(home,'工具;离线')
    fs.mkdirSync(nested)
    fs.copyFileSync(exe,path.join(nested,'fixture.exe'))
    assert.equal(findTool('fixture','.;"' + nested + '";' + home),path.join(nested,'fixture.exe'))
  }
  assert.equal(first.root, path.join(windows?args.localAppData:path.join(home,'Library','Application Support'),'Corvix','local'))
  const db = path.join(first.root,'state.db')
  const inode = fs.statSync(db,{bigint:true}).ino
  fs.writeFileSync(path.join(first.root,'fixture.txt'),'已保存')
  const second = locations({...args,parent:path.join(root,'build2')})
  assert.equal(second.root,first.root)
  assert.equal(fs.statSync(db,{bigint:true}).ino,inode)
  assert.equal(fs.readFileSync(path.join(second.root,'fixture.txt'),'utf8'),'已保存')
  fs.writeFileSync(path.join(second.root,'.corvix-local'),'stale')
  assert.throws(()=>locations(args))
})

test('Git 中文目录、工作树、变更、联接点和只读文件', t => {
  const root=base(t)
  const repo=require('../runtime/repo.cjs')
  if (windows) {
    for (const p of ['\\\\example.invalid\\share', 'C:\\test:metadata', '\\\\?\\C:\\work']) {
      assert.throws(()=>repo.openRepo(p),/本机磁盘/)
      assert.throws(()=>repo.openFolder(p,root,root),/本机磁盘/)
    }
  }
  const dir=path.join(root,'演示 项目')
  fs.mkdirSync(dir)
  repo.git(dir,['init','-b','main','--template='])
  fs.writeFileSync(path.join(dir,'说明.txt'),'v1\n')
  repo.git(dir,['add','.'])
  repo.git(dir,['-c','user.name=Test','-c','user.email=fixture@example.invalid','commit','-m','init'])
  const source=repo.openRepo(dir)
  const id=randomUUID()
  const workspaceInfo=repo.createWorkspace(source,root,id)
  const {workspace}=workspaceInfo
  assert.equal(fs.readFileSync(path.join(workspace,'说明.txt'),'utf8'),'v1\n')
  fs.writeFileSync(path.join(workspace,'说明.txt'),'v2\n')
  assert.match(repo.git(workspace,['diff']),/\+v2/)
  assert.equal(repo.openRepo(dir).dirty,false)
  const scan=require('../runtime/parallel-scan.cjs').scan([{id,repo:workspaceInfo}],root)
  assert.equal(scan.trees.length,1)
  assert.ok(!scan.trees[0].invalid)
  assert.ok(scan.trees[0].changes.some(c=>c.file==='说明.txt'))
  const {resolveIn}=require('../runtime/agent-tools.cjs')
  fs.symlinkSync(dir,path.join(workspace,'outside'),windows?'junction':'dir')
  assert.ok(!resolveIn(workspace,'outside/说明.txt').ok)
  assert.ok(resolveIn(workspace,'说明.txt').ok)
  if (windows) for (const name of ['NUL','a:b','CON.txt','..\\other','D:test','a.']) {
    assert.ok(!resolveIn(workspace,name,{allowMissing:true}).ok, name)
  }
})

test('新文件提交后无残留硬链接，可再次修改并读取技能附件',t=>{
  const root=base(t)
  const tools=require('../runtime/agent-tools.cjs')
  const file=path.join(root,'备注.txt')
  for(const action of ['create','modify']){
    const preview=tools.planPatch(root,[{path:'备注.txt',action,content:action}])
    assert.ok(preview.plan,preview.error)
    const applied=tools.applyPatch(root,preview.plan)
    assert.equal(applied.results[0].status,'written',applied.results[0].reason)
    assert.deepEqual(fs.readdirSync(root),['备注.txt'])
    assert.equal(fs.statSync(file).nlink,1)
    assert.equal(tools.readFile(root,'备注.txt').content,action)
  }
  assert.equal(require('../runtime/skills.cjs').snapshot(root)[0].data.toString(),'modify')
  fs.linkSync(file,path.join(root,'second'))
  assert.ok(tools.readFile(root,'备注.txt').error)
})
