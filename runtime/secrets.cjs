// 模型服务的 API Key 只存 macOS 钥匙串，不写进任何文件、任务库或日志。
// 调度器自身的 HOME 是数据目录，钥匙串要用用户真实的 HOME 才能找到，所以调用 security 时单独传入。
// 写入走 `security -i` 的标准输入，密钥不出现在命令行参数（进程列表）里。
// 测试档可以用 CORVIX_SECRET_FILE 指向一个临时 JSON 文件代替钥匙串，避免测试碰到真实钥匙串。
const fs = require('node:fs')
const { spawnSync } = require('node:child_process')

const SECURITY = '/usr/bin/security'
const ACCOUNT = 'corvix'
const SERVICE = /^local\.quhor\.corvix\.[a-z0-9-]{1,64}$/
// 允许的密钥字符：可见 ASCII，不含空白、引号和反斜杠。常见服务的 Key 都在这个范围内。
const VALUE = /^[\x21\x23-\x26\x28-\x5b\x5d-\x7e]{8,512}$/

const service = (id) => 'local.quhor.corvix.' + id

function backend(env = process.env, testProfile = false) {
  const file = env.CORVIX_SECRET_FILE
  if (file) {
    if (!testProfile) throw Error('只有测试档可以用文件代替钥匙串')
    return fileStore(file)
  }
  return keychain(env.CORVIX_USER_HOME)
}

function keychain(home) {
  if (!home) throw Error('缺少用户目录，无法访问钥匙串')
  const run = (args, input) =>
    spawnSync(SECURITY, args, {
      input,
      env: { HOME: home, PATH: '/usr/bin:/bin' },
      encoding: 'utf8',
      timeout: 15000,
    })
  return {
    get(id) {
      const r = run(['find-generic-password', '-a', ACCOUNT, '-s', check(id), '-w'])
      return r.status === 0 ? r.stdout.replace(/\n$/, '') : null
    },
    has(id) {
      return run(['find-generic-password', '-a', ACCOUNT, '-s', check(id)]).status === 0
    },
    set(id, value) {
      guardValue(value)
      // -U：已存在时更新。命令经标准输入交给 security，失败时不回显输入内容。
      const r = run(['-i'], `add-generic-password -U -a ${ACCOUNT} -s ${check(id)} -w "${value}"\n`)
      if (r.status !== 0 || !this.has(id)) throw Error('密钥没能存进钥匙串，请重新输入。不会改用明文保存')
    },
    remove(id) {
      run(['delete-generic-password', '-a', ACCOUNT, '-s', check(id)])
      if (this.has(id)) throw Error('没能从钥匙串删除这个密钥')
    },
  }
}

// 测试用：一个 0600 的 JSON 文件。
function fileStore(file) {
  const read = () => {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch {
      return {}
    }
  }
  const write = (all) => fs.writeFileSync(file, JSON.stringify(all), { mode: 0o600 })
  return {
    get: (id) => read()[check(id)] ?? null,
    has: (id) => Object.hasOwn(read(), check(id)),
    set(id, value) {
      guardValue(value)
      write({ ...read(), [check(id)]: value })
    },
    remove(id) {
      const all = read()
      delete all[check(id)]
      write(all)
    },
  }
}

function check(id) {
  const s = service(id)
  if (!SERVICE.test(s)) throw Error('密钥条目名称无效')
  return s
}

function guardValue(value) {
  if (typeof value !== 'string' || !VALUE.test(value))
    throw Error('API Key 格式不对：应为 8–512 位可见字符，不能含空格或引号')
}

module.exports = { backend, service, VALUE }
