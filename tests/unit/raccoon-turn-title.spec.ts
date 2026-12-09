/**
 * `raccoonTurnTitle` 的守卫：只取**用户真输入**（`source.kind === 'user'`），
 * 并按**显示宽度 40 列**截断（= 20 个汉字 / 40 个英文字母）。
 *
 * ⚠️ 判据来自 DSH 的 `MessageSourceMap`（26 种 source kind），不是猜 `role`
 * 也不是猜内容前缀。`role:'user'` 的消息里有大量注入内容，必须靠 `source.kind` 排除。
 */
import { describe, expect, it } from 'vitest'
import { raccoonCodePointWidth, raccoonTruncateByWidth, raccoonTurnTitle } from '../../src/raccoon-adapter.js'

const user = (content: unknown, kind = 'user') => ({ role: 'user', content, source: { kind } })
const text = (t: string) => [{ type: 'text', text: t }]

describe('raccoonTurnTitle：只认 source.kind === "user"', () => {
  it('取普通用户消息（kind=user）', () => {
    expect(raccoonTurnTitle([user(text('你好'))])).toBe('你好')
  })

  it('★ user-rpc 也是 kind="user" ⇒ 同样取到（GUI 输入走这条）', () => {
    /** `user-rpc: { kind: 'user'; rpcId }` —— kind 同为 'user'。 */
    expect(raccoonTurnTitle([
      { role: 'user', content: text('界面里打的字'), source: { kind: 'user', rpcId: 'r-1' } },
    ])).toBe('界面里打的字')
  })

  it('★ 取**最后一条**用户消息（本轮）', () => {
    expect(raccoonTurnTitle([
      user(text('第一轮的问题')),
      { role: 'assistant', content: text('回答'), source: { kind: 'model' } },
      user(text('第二轮的问题')),
    ])).toBe('第二轮的问题')
  })

  it('★ 22 种非用户 kind 全部跳过（它们同样是 role:"user"）', () => {
    const kinds = [
      'runtime-context', 'user-approval', 'user-question-reply', 'retry',
      'action-cards', 'model-selection', 'tool-registry', 'plan-mode', 'goal',
      'schedule', 'webhook', 'session-reference', 'skill-invocation', 'ptc-mode',
      'cordis-host-runner', 'compact-checkpoint', 'working-directory',
      'team-message', 'agent-message', 'subagent-settled', 'system-prompt', 'tool',
    ]
    for (const kind of kinds) {
      expect(raccoonTurnTitle([user(text('不该被当成标题'), kind)], undefined), kind).toBeUndefined()
    }
  })

  it('★ 注入内容在前、真提问在后 ⇒ 取真提问（不被 runtime-context 干扰）', () => {
    expect(raccoonTurnTitle([
      user(text('<system-reminder>运行上下文…</system-reminder>'), 'runtime-context'),
      user(text('真正的提问')),
    ])).toBe('真正的提问')
  })

  it('★ 只有注入内容 ⇒ undefined（头不发）', () => {
    expect(raccoonTurnTitle([
      user(text('<system-reminder>…</system-reminder>'), 'runtime-context'),
      user(text('批准'), 'user-approval'),
    ])).toBeUndefined()
  })

  it('没有 source 的消息不当作白名单（跳过）', () => {
    expect(raccoonTurnTitle([{ role: 'user', content: text('无 source') }])).toBeUndefined()
  })

  it('空文本 / 无 user 消息 ⇒ undefined', () => {
    expect(raccoonTurnTitle([user(text('   \n '))])).toBeUndefined()
    expect(raccoonTurnTitle([user([])])).toBeUndefined()
    expect(raccoonTurnTitle([])).toBeUndefined()
    expect(raccoonTurnTitle(undefined)).toBeUndefined()
  })

  it('只拼文本片段（图片 / 工具结果不进标题）', () => {
    expect(raccoonTurnTitle([user([
      { type: 'image', attachment: 'a.png' },
      { type: 'text', text: '这张图是什么' },
      { type: 'tool-result', id: 'x' },
    ])])).toBe('这张图是什么')
  })

  it('换行与连续空白压成单空格', () => {
    expect(raccoonTurnTitle([user(text('  帮我\n\n看看   这个\t问题  '))])).toBe('帮我 看看 这个 问题')
  })
})

describe('raccoonTurnTitle：按显示宽度 40 列截断', () => {
  it('★ 20 个汉字 = 40 列 ⇒ 不截断', () => {
    const twenty = '一二三四五六七八九十一二三四五六七八九十'
    expect([...twenty]).toHaveLength(20)
    expect(raccoonTurnTitle([user(text(twenty))])).toBe(twenty)
  })

  it('★ 21 个汉字 ⇒ 截到 20 个（40 列）', () => {
    const twentyOne = '一二三四五六七八九十一二三四五六七八九十一'
    expect(raccoonTurnTitle([user(text(twentyOne))])).toBe('一二三四五六七八九十一二三四五六七八九十')
  })

  it('★ 40 个英文字母 ⇒ 不截断；41 个 ⇒ 截到 40', () => {
    const forty = 'a'.repeat(40)
    expect(raccoonTurnTitle([user(text(forty))])).toBe(forty)
    expect(raccoonTurnTitle([user(text('a'.repeat(41)))])).toBe(forty)
  })

  it('★ 中英混排按列累加（10 汉字 + 20 字母 = 恰好 40 列）', () => {
    const mixed = '一二三四五六七八九十' + 'b'.repeat(20)
    expect(raccoonTurnTitle([user(text(mixed))])).toBe(mixed)
    expect(raccoonTurnTitle([user(text(mixed + 'c'))])).toBe(mixed)
  })

  it('★ emoji 占 2 列且不会被切半', () => {
    const s = '一二三四五六七八九十一二三四五六七八九🦝尾'
    const got = raccoonTurnTitle([user(text(s))])
    expect(got).toBe('一二三四五六七八九十一二三四五六七八九🦝')
    for (const ch of got ?? '') {
      const cp = ch.codePointAt(0) ?? 0
      expect(cp >= 0xd800 && cp <= 0xdfff, '不得出现孤立代理对').toBe(false)
    }
  })

  it('自定义 maxWidth 生效', () => {
    expect(raccoonTurnTitle([user(text('一二三四五'))], { maxWidth: 6 })).toBe('一二三')
  })
})

describe('宽度工具函数', () => {
  it('raccoonCodePointWidth：汉字/全角/emoji=2，ASCII=1，组合符=0', () => {
    expect(raccoonCodePointWidth('一'.codePointAt(0))).toBe(2)
    expect(raccoonCodePointWidth('，'.codePointAt(0))).toBe(2)
    expect(raccoonCodePointWidth('Ａ'.codePointAt(0))).toBe(2)
    expect(raccoonCodePointWidth('🦝'.codePointAt(0))).toBe(2)
    expect(raccoonCodePointWidth('a'.codePointAt(0))).toBe(1)
    expect(raccoonCodePointWidth(' '.codePointAt(0))).toBe(1)
    expect(raccoonCodePointWidth(0x0301)).toBe(0)
  })

  it('raccoonTruncateByWidth：预算不够时宁可少一个字符，也不超', () => {
    expect(raccoonTruncateByWidth('一二三', 5)).toBe('一二')
    expect(raccoonTruncateByWidth('abcde', 3)).toBe('abc')
    expect(raccoonTruncateByWidth('一二三', 6)).toBe('一二三')
    /** 预算为奇数时，汉字（2 列）放不下就不放。 */
    expect(raccoonTruncateByWidth('一', 1)).toBe('')
  })
})