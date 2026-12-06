/**
 * ★★★ CodeArts 选号必须拿到稳定 sessionId（2026-12-07 用户报障）。
 *
 * 症状：codearts 开了「同档次内循环请求」，主对话仍固定一个账号。
 *
 * 与 officeace 的锁定态不同：codearts **未锁定**。它的风险在 adapter：
 * `resolveCredential` 若收到 `undefined`，游标写入被静默丢弃 ⇒ 永远首次选号。
 *
 * 本文件钉住 CodeArtsAdapter 的三处选号调用都必须回退到 `this.sessionId`。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(import.meta.dirname, '../..')
const SRC = readFileSync(join(ROOT, 'src/llm-adapter.ts'), 'utf8')
  .replace(/(^|[^:])\/\/[^\n]*/g, (_, p: string) => p)
  .replace(/\/\*[\s\S]*?\*\//g, '')
const INDEX = readFileSync(join(ROOT, 'src/index.ts'), 'utf8')
  .replace(/(^|[^:])\/\/[^\n]*/g, (_, p: string) => p)
  .replace(/\/\*[\s\S]*?\*\//g, '')

describe('★★★ CodeArtsAdapter 选号 sessionId 回退', () => {
  it('★★★ 三处 resolveCredential 调用都带 `?? this.sessionId`', () => {
    const start = SRC.indexOf('export class CodeArtsAdapter')
    const end = SRC.indexOf('export function registerCodeArtsLlm', start)
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const body = SRC.slice(start, end)
    const calls = body.match(/this\.options\.resolveCredential\(options\.model,[^\n]+/g) ?? []
    expect(calls.length, '★ 应恰好三处选号调用').toBe(3)
    for (const call of calls) {
      expect(call, '★★★ 宿主没传 sessionId 时必须回退到适配器稳定 id').toContain(
        'options.sessionId ?? this.sessionId',
      )
    }
  })

  it('★★★ 不得再出现裸传 `options.sessionId` 的选号调用', () => {
    const start = SRC.indexOf('export class CodeArtsAdapter')
    const end = SRC.indexOf('export function registerCodeArtsLlm', start)
    const body = SRC.slice(start, end)
    expect(
      body,
      '★★ 裸传 undefined 会让游标永远写不进去（本次缺陷）',
    ).not.toMatch(/resolveCredential\(options\.model, options\.sessionId\)/)
  })
})

describe('★★★ 八档选号入口不得只挂在「锁定永久积分」上', () => {
  it('★★★ 未锁定但开关开也必须进入八档选号', () => {
    /**
     * 真根因（2026-12-07 截图）：codearts 未锁定，原先只有
     * `if (pool.permanentLocked('codearts'))` 才进 pickBuddyAccount，
     * 所以循环开关、最高积分、游标全是死代码。
     */
    expect(INDEX).toContain('const codeartsUseTieredSelection = pool.permanentLocked')
    expect(INDEX).toMatch(/codeartsUseTieredSelection[\s\S]{0,140}sameTierRoundRobin\?\.\('codearts'\) === true/)
    expect(INDEX, '★★ 未锁定时必须允许永久档').toContain('allowPermanent: !pool.permanentLocked')
  })

  it('★★★ 未锁定时八档失败必须回落普通选号，不得抛 lockedError', () => {
    const at = INDEX.indexOf('if (picked.kind === \'account\')')
    expect(at).toBeGreaterThan(0)
    const body = INDEX.slice(at, at + 900)
    expect(body, '★★ 只有锁定态才允许抛 lockedError').toContain('pool.permanentLocked')
  })
})
