/**
 * ★★★ 千问国际站「登录判重」的守卫（2026-12-12 用户要求）。
 *
 * ## 背景（真实缺陷）
 *
 * `account.create` 的 id / ref 是 `shortId()` 随机生成的 ⇒ 同一个千问账号重复登录
 * 每次都会造出一张新卡片 + 一份新凭据，全部指向同一个 `user_id`。而本家身份串取
 * `access_token`（每次重登都变）⇒ 限流与轮换把它们当成不同账号 = 同一账号自相轮换。
 *
 * ## 用户决定的行为
 *
 * 判重命中 ⇒ **只提示、不保存**（不替换旧凭据：替换不可逆且影响 dsh home 级共享文件）。
 *
 * ## 判据为什么是「读凭据里的 user_id」
 *
 * 修复之前建的账号 id 是随机的 ⇒ 只比 `qwenworkSlotNamesOf(userId)` 的稳定 id 会漏判。
 */
import { describe, expect, it, vi } from 'vitest'
import { findQwenworkDuplicateByUserId } from '../../src/jet-hub-rpc.js'

type Account = { id: string; nickname: string; credentialRef: string }

/** 造一条账号条目（ref 里**不含** `-`：避免测试里出现需要加引号的对象键）。 */
function account(id: string): Account {
  return { id, nickname: id, credentialRef: `QWENWORKINTL_ACCOUNT_${id.replace(/[^A-Za-z0-9]/g, '_').toUpperCase()}` }
}

/** ref → 凭据 JSON 字符串（`undefined` = 解析不到）。 */
function refsOf(pairs: ReadonlyArray<readonly [Account, string | undefined]>): Record<string, string | undefined> {
  return Object.fromEntries(pairs.map(([a, v]) => [a.credentialRef, v]))
}

function resolverOf(refs: Record<string, string | undefined>) {
  return vi.fn(async (ref: string) => {
    const value = refs[ref]
    return value === undefined ? undefined : { value }
  })
}

const cred = (userId: unknown) => JSON.stringify({ access_token: 't', user_id: userId })

describe('findQwenworkDuplicateByUserId：按凭据里的 user_id 判重', () => {
  it('★ 命中：池里已有同 user_id 的账号 ⇒ 返回它', async () => {
    const a = account('qwenworkintl-aaaa1111')
    const b = account('qwenworkintl-bbbb2222')
    const resolve = resolverOf(refsOf([[a, cred('user-1')], [b, cred('user-2')]]))
    const hit = await findQwenworkDuplicateByUserId(resolve, [a, b], 'user-2', 'qwenworkintl-new')
    expect(hit?.id).toBe('qwenworkintl-bbbb2222')
  })

  it('★ 必须跳过「本次登录刚建的占位条目」（否则自己命中自己）', async () => {
    const self = account('qwenworkintl-self')
    const old = account('qwenworkintl-old')
    const resolve = resolverOf(refsOf([[self, cred('same-user')], [old, cred('same-user')]]))
    const hit = await findQwenworkDuplicateByUserId(resolve, [self, old], 'same-user', 'qwenworkintl-self')
    expect(hit?.id, '自己那条不算重复').toBe('qwenworkintl-old')
  })

  it('★ 只有自己一条 ⇒ undefined（首次登录不误判）', async () => {
    const self = account('qwenworkintl-self')
    const resolve = resolverOf(refsOf([[self, cred('u1')]]))
    expect(await findQwenworkDuplicateByUserId(resolve, [self], 'u1', 'qwenworkintl-self')).toBeUndefined()
  })

  it('不同 user_id ⇒ undefined', async () => {
    const a = account('qwenworkintl-a')
    const resolve = resolverOf(refsOf([[a, cred('user-a')]]))
    expect(await findQwenworkDuplicateByUserId(resolve, [a], 'user-b', 'x')).toBeUndefined()
  })

  it('凭据解析不到（undefined）⇒ 跳过，不误判', async () => {
    const a = account('qwenworkintl-a')
    const resolve = resolverOf(refsOf([[a, undefined]]))
    expect(await findQwenworkDuplicateByUserId(resolve, [a], 'user-a', 'x')).toBeUndefined()
  })

  it('凭据 JSON 损坏 ⇒ 跳过（不抛）', async () => {
    const a = account('qwenworkintl-a')
    const resolve = resolverOf(refsOf([[a, '{broken']]))
    expect(await findQwenworkDuplicateByUserId(resolve, [a], 'user-a', 'x')).toBeUndefined()
  })

  it('user_id 不是字符串（数字/对象）⇒ 不匹配', async () => {
    const a = account('qwenworkintl-a')
    const b = account('qwenworkintl-b')
    const resolve = resolverOf(refsOf([[a, cred(123)], [b, cred({ x: 1 })]]))
    expect(await findQwenworkDuplicateByUserId(resolve, [a, b], '123', 'x')).toBeUndefined()
  })

  it('★ 空 userId ⇒ 直接 undefined，且**不读任何凭据**', async () => {
    /** ⚠️ 池里故意放一条 user_id 也是空串的账号：没有早退就会被误判成重复。 */
    const a = account('qwenworkintl-a')
    const resolve = resolverOf(refsOf([[a, cred('')]]))
    expect(await findQwenworkDuplicateByUserId(resolve, [a], '   ', 'x')).toBeUndefined()
    expect(resolve).not.toHaveBeenCalled()
  })

  it('★ 多条命中 ⇒ 返回**第一条**（顺序稳定，便于日志归因）', async () => {
    const a = account('qwenworkintl-a')
    const b = account('qwenworkintl-b')
    const resolve = resolverOf(refsOf([[a, cred('dup')], [b, cred('dup')]]))
    expect((await findQwenworkDuplicateByUserId(resolve, [a, b], 'dup', 'x'))?.id).toBe('qwenworkintl-a')
  })

  it('空账号池 ⇒ undefined', async () => {
    const resolve = resolverOf({})
    expect(await findQwenworkDuplicateByUserId(resolve, [], 'u1', 'x')).toBeUndefined()
  })
})