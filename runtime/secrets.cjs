// 模型服务的 API Key 只存 macOS 钥匙串或 Windows 凭据管理器，不写进任何文件、任务库或日志。
// 调度器自身的 HOME 是数据目录，钥匙串要用用户真实的 HOME 才能找到，所以调用 security 时单独传入。
// 写入走 `security -i` 的标准输入，密钥不出现在命令行参数（进程列表）里。
// 测试档默认只用内存。仅跨重启测试显式指定 CORVIX_SECRET_FILE，禁止退回系统钥匙串。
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
  if (testProfile) {
    const values = new Map()
    return {
      get: (id) => values.get(check(id)) ?? null,
      has: (id) => values.has(check(id)),
      set(id, value) {
        guardValue(value)
        values.set(check(id), value)
      },
      remove: (id) => values.delete(check(id)),
    }
  }
  if (process.platform === 'win32') return windowsVault(require('./windows-host.cjs').credential)
  return keychain(env.CORVIX_USER_HOME)
}

// security 用 44 表示“找不到条目”（errSecItemNotFound）。钥匙串文件不存在时也返回 44，
// 所以只有默认钥匙串本身可访问时，44 才能当成“确认不存在”。
const NOT_FOUND = 44

// exec 只为测试注入：参数 (args, input)，返回 { status, stdout }；超时或无法启动时 status 为 null。
function keychain(home, exec) {
  if (!home) throw Error('缺少用户目录，无法访问钥匙串')
  const run =
    exec ??
    ((args, input) =>
      spawnSync(SECURITY, args, {
        input,
        env: { HOME: home, PATH: '/usr/bin:/bin' },
        encoding: 'utf8',
        timeout: 15000,
      }))
  const reachable = () => {
    const r = run(['default-keychain'])
    const file = r.status === 0 ? String(r.stdout ?? '').trim().replace(/^"|"$/g, '') : ''
    return !!file && fs.existsSync(file)
  }
  return {
    // present：确认存在；absent：确认不存在；unknown：超时、拒绝访问、无法启动等，无法核实。
    lookup(id) {
      const r = run(['find-generic-password', '-a', ACCOUNT, '-s', check(id)])
      if (r.status === 0) return 'present'
      return r.status === NOT_FOUND && reachable() ? 'absent' : 'unknown'
    },
    get(id) {
      const r = run(['find-generic-password', '-a', ACCOUNT, '-s', check(id), '-w'])
      return r.status === 0 ? r.stdout.replace(/\n$/, '') : null
    },
    has(id) {
      return this.lookup(id) === 'present'
    },
    set(id, value) {
      guardValue(value)
      // 默认库缺失时，直接写入会让系统要求重置整个钥匙串。应用只报告失败，不替用户修复。
      if (!reachable()) throw Error('默认钥匙串不可用，已停止保存。请检查当前用户的登录钥匙串。')
      // -U：已存在时更新。命令经标准输入交给 security，失败时不回显输入内容。
      const r = run(['-i'], `add-generic-password -U -a ${ACCOUNT} -s ${check(id)} -w "${value}"\n`)
      if (r.status !== 0 || !this.has(id)) throw Error('密钥没能存进钥匙串，请重新输入。不会改用明文保存')
    },
    remove(id) {
      run(['delete-generic-password', '-a', ACCOUNT, '-s', check(id)])
      // 不看删除命令自己的返回，只认事后核实：确认不存在才算删掉，查不到状态按没删掉处理。
      const state = this.lookup(id)
      if (state === 'present') throw Error('没能从钥匙串删除这个密钥')
      if (state === 'unknown') throw Error('无法核实密钥是否已从钥匙串删除')
    },
  }
}

// 与钥匙串相同，拒绝访问和条目不存在必须分开。仅通过管道交接凭据内容。
function windowsVault(run) {
  return {
    lookup(id) {
      const { status } = run(['lookup', check(id)])
      return status === 0 ? 'present' : status === NOT_FOUND ? 'absent' : 'unknown'
    },
    get(id) {
      const r = run(['get', check(id)])
      return r.status === 0 && VALUE.test(r.stdout) ? r.stdout : null
    },
    has(id) { return this.lookup(id) === 'present' },
    set(id, value) {
      guardValue(value)
      if (run(['save', check(id)], value).status !== 0 || this.get(id) !== value)
        throw Error('Windows 凭据管理器保存失败，未改用明文保存')
    },
    remove(id) {
      run(['remove', check(id)])
      if (this.lookup(id) !== 'absent') throw Error('无法核实 Windows 凭据是否已删除')
    },
  }
}

// 测试用：一个 0600 的 JSON 文件。值不是文字的条目表示“在，但读不出来”。
function fileStore(file) {
  const read = () => {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch (e) {
      // 只有文件还没建才算“没有条目”；读不了、内容损坏都要报错，不能当成不存在。
      if (e.code === 'ENOENT') return {}
      throw e
    }
  }
  const write = (all) => fs.writeFileSync(file, JSON.stringify(all), { mode: 0o600 })
  return {
    get(id) {
      const value = read()[check(id)] ?? null
      if (value !== null && typeof value !== 'string') throw Error('读不到这个条目')
      return value
    },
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

module.exports = { backend, keychain, windowsVault, service, VALUE }
