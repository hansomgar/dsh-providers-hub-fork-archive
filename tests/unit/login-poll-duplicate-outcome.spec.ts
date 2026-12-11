/**
 * ★★★ 「该账号已存在」必须走弹窗、不能把账号列表切成错误态（2026-12-12 用户报障）。
 *
 * ## 报障原话
 *
 * 截图里整块面板变成「登录失败：该账号已存在…」+「重新读取」，用户说
 * 「不应该这样提示…容易让人以为全部凭据都坏了」。
 *
 * ## 根因
 *
 * 客户端登录轮询的终态失败一律 `setError()` + `setPhase('error')` —— 那是**面板级**
 * 状态，渲染出来是「错误 + 重新读取」，**整块账号列表消失**。
 *
 * ## 修法
 *
 * 宿主判重时回 `duplicate: true`（与普通失败区分），客户端分类成 `duplicate`，
 * 只弹窗提示、列表保持不变。
 *
 * ⚠️ 判据顺序 `success === false` 先于 `done`（Gitee issue IKLI7J）。
 */
import { describe, expect, it, vi } from 'vitest'

/**
 * ⚠️ 必须先 mock `react`：`jet-hub.js` 顶层 `import * as React from 'react'`，
 * 而本仓库**没有**装 react（宿主注入的 external）⇒ 不 mock 会 ERR_MODULE_NOT_FOUND。
 * 与 `jet-hub-credit-row-states.spec.ts` 同一套替身。
 */
vi.mock('react', () => ({
  createElement: () => null,
  Fragment: 'Fragment',
  StrictMode: 'StrictMode',
  Component: class {},
}))

type Outcome = { kind: string; message?: string }

async function classify(pollRes: unknown): Promise<Outcome> {
  const mod = await import('../../plugin-src/client/jet-hub.js')
  const fn = (mod as unknown as { loginPollFailureOutcome?: (r: unknown) => Outcome }).loginPollFailureOutcome
  if (typeof fn !== 'function') throw new Error('loginPollFailureOutcome 未导出：守卫无法覆盖')
  return fn(pollRes)
}

describe('loginPollFailureOutcome', () => {
  it('★★★ 判重命中 ⇒ kind=duplicate（**不得**归成 error，否则整块列表会被错误态顶掉）', async () => {
    const out = await classify({
      done: true,
      success: false,
      duplicate: true,
      error: '该账号已存在：同一账号已在账号池中，本次登录未保存。',
    })
    expect(out.kind).toBe('duplicate')
    expect(out.message).toContain('该账号已存在')
  })

  it('★★ 判重命中但宿主没给文案 ⇒ 用兜底文案（不能空弹窗）', async () => {
    const out = await classify({ done: true, success: false, duplicate: true })
    expect(out.kind).toBe('duplicate')
    expect(out.message ?? '').toContain('已存在')
  })

  it('★ 普通登录失败 ⇒ kind=error（沿用面板错误态）', async () => {
    expect(await classify({ done: true, success: false, error: '授权被拒绝' }))
      .toEqual({ kind: 'error', message: '授权被拒绝' })
  })

  it('★ 普通失败无文案 ⇒ 兜底文案里要有「新建账号」指引', async () => {
    const out = await classify({ done: true, success: false })
    expect(out.kind).toBe('error')
    expect(out.message ?? '').toContain('新建账号')
  })

  it('★ 在途（done 不为 true）⇒ pending，什么都不做', async () => {
    expect(await classify({ done: false })).toEqual({ kind: 'pending' })
    expect(await classify({})).toEqual({ kind: 'pending' })
    expect(await classify(undefined)).toEqual({ kind: 'pending' })
  })

  it('★ 成功终态 ⇒ done', async () => {
    expect(await classify({ done: true })).toEqual({ kind: 'done' })
    expect(await classify({ done: true, success: true })).toEqual({ kind: 'done' })
  })

  it('★ 只有 success:false 而没有 done ⇒ 仍按 duplicate/error 报（对 done 取值不敏感）', async () => {
    expect((await classify({ success: false, duplicate: true })).kind).toBe('duplicate')
    expect((await classify({ success: false })).kind).toBe('error')
  })

  it('★ duplicate 只认布尔 true（字符串 "true" 不算，避免脏数据误判）', async () => {
    const out = await classify({ done: true, success: false, duplicate: 'true', error: 'x' })
    expect(out.kind).toBe('error')
  })
})