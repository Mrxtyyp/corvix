// F23 离线推演。身份和额度都是虚构的，每次运行重新初始化。
import { pathToFileURL } from 'node:url'

export function createDemo() {
  let pool = 100
  const balances = new Map([['甲', 0], ['乙', 0]])
  const ledger = new Map()

  function apply(actor, action, member, amount, id) {
    if (action === '使用') {
      if (!balances.has(actor) || actor !== member) throw Error('只能使用自己的在队额度')
    } else if (actor !== '管理' || !['分配', '撤销', '离队'].includes(action)) {
      throw Error('没有操作权限')
    }
    if (!Number.isSafeInteger(id) || id <= 0) throw Error('需要正整数请求号')
    if (!Number.isSafeInteger(amount) || (action === '离队' ? amount !== 0 : amount <= 0)) {
      throw Error('无效额度')
    }
    const prior = ledger.get(id)
    if (prior) {
      // 离队请求不指定回收额，回执记录当时实际收回的余额。
      if (prior.actor !== actor || prior.member !== member || prior.action !== action ||
          (action !== '离队' && prior.amount !== amount)) {
        throw Error('请求号冲突')
      }
      return { ...prior }
    }

    if (!balances.has(member)) throw Error('成员不在团队中')
    const balance = balances.get(member)
    if (action === '离队') {
      amount = balance
      balances.delete(member)
      pool += amount
    } else if (action === '分配') {
      if (amount > pool) throw Error('团队可分配额度不足')
      pool -= amount
      balances.set(member, balance + amount)
    } else {
      if (amount > balance) throw Error('个人剩余额度不足')
      balances.set(member, balance - amount)
      if (action === '撤销') pool += amount
    }
    const row = { id, actor, action, member, amount }
    ledger.set(id, row)
    return { ...row }
  }

  function view(actor) {
    const all = actor === '管理' || actor === '审计'
    if (!all && !balances.has(actor)) throw Error('没有查询权限')
    const rows = Array.from(ledger.values()).filter(row => all || row.member === actor).map(row => ({ ...row }))
    if (all) return { pool, balances: Object.fromEntries(balances), rows }
    return { balance: balances.get(actor), rows }
  }
  return { apply, view }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { apply, view } = createDemo()
  apply('管理', '分配', '甲', 60, 1)
  apply('甲', '使用', '甲', 20, 2)
  apply('甲', '使用', '甲', 20, 2)
  apply('管理', '撤销', '甲', 10, 3)
  apply('管理', '分配', '乙', 50, 4)
  console.log('成员乙', view('乙'))
  apply('管理', '离队', '甲', 0, 5)
  const { pool, balances, rows } = view('审计')
  console.table(rows)
  console.log('可分配', pool, '在队成员剩余', balances)
}
