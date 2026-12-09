/**
 * `raccoonTurnTitle` 的守卫：`X-RACCOON-Title` = 本轮用户提问前 N 字。
 *
 * ⚠️ 这是**刻意偏离**官方语义（官方是会话标题、逐轮稳定；我们取本轮提问 ⇒ 逐轮变化）。
 * 用例锁的是这个「已确认的偏差」，以及几条容易写错的边界：
 *  - 中文 / emoji 不能被截成半个字符（按**码点**截）；
 *  - 图片、工具结果等非文本片段不能混进标题；
 *  - DSH 注入的运行上下文块（`[Host …]`）不能被当成用户原话；
 *  - 拿不到任何可用文本时**整条头不发**（不是发空值）。
 */
import { describe, expect, it } from 'vitest'
import { raccoonTurnTitle } from '../../src/raccoon-adapter.js'

const user = (content: unknown) => ({ role: 'user', content })
const text = (t: string) => [{ type: 'text', text: t }]

describe('raccoonTurnTitle', () => {
  it('取**最后一条** user 消息的前 20 字', () => {
    expect(raccoonTurnTitle([
      user(text('第一轮问了很多很多很多很多很多很多很多很多很多内容')),
      { role: 'assistant', content: text('回答') },
      user(text('第二轮问题')),
    ])).toBe('第二轮问题')
  })

  it('★ 正好 20 个码点不截断，超出才截', () => {
    const exactly = '一二三四五六七八九十一二三四五六七八九十'
    expect([...exactly]).toHaveLength(20)
    expect(raccoonTurnTitle([user(text(exactly))])).toBe(exactly)
    expect(raccoonTurnTitle([user(text(exactly + '多'))])).toBe(exactly)
  })

  it('★ emoji（代理对）按码点截，不产生半个字符', () => {
    /** 19 个汉字 + 1 个 emoji + 1 个汉字 ⇒ 截 20 码点应得「19汉+emoji」，不能切开代理对 */
    const s = '一二三四五六七八九十一二三四五六七八九🦝尾'
    const got = raccoonTurnTitle([user(text(s))])
    expect(got).toBe('一二三四五六七八九十一二三四五六七八九🦝')
    /** 关键：结果里没有孤立代理对 */
    for (const ch of got ?? '') {
      const cp = ch.codePointAt(0) ?? 0
      expect(cp >= 0xd800 && cp <= 0xdfff).toBe(false)
    }
  })

  it('★ 换行 / 连续空白压成单空格并去首尾', () => {
    expect(raccoonTurnTitle([user(text('  帮我\n\n看看   这个\t问题  '))])).toBe('帮我 看看 这个 问题')
  })

  it('★ 多段内容只拼文本片段（图片 / 工具结果不进标题）', () => {
    expect(raccoonTurnTitle([user([
      { type: 'image', attachment: 'a.png' },
      { type: 'text', text: '这张图是什么' },
      { type: 'tool-result', id: 'x' },
    ])])).toBe('这张图是什么')
  })

  it('字符串形态的 content 也认', () => {
    expect(raccoonTurnTitle([user('纯字符串内容')])).toBe('纯字符串内容')
  })

  it('★ 跳过 DSH 注入的运行上下文块（`[Host …`）⇒ 回退到上一条真正的提问', () => {
    expect(raccoonTurnTitle([
      user(text('用户真问的问题')),
      user(text('[Host UI language: Chinese. Use this language for user-visible …')),
    ])).toBe('用户真问的问题')
  })

  it('★ 只有上下文块 / 空消息 ⇒ undefined（调用方整条头不发）', () => {
    expect(raccoonTurnTitle([user(text('[Host runtime reference source=runtime]'))])).toBeUndefined()
    expect(raccoonTurnTitle([user(text('   \n  '))])).toBeUndefined()
    expect(raccoonTurnTitle([user([])])).toBeUndefined()
    expect(raccoonTurnTitle([])).toBeUndefined()
    expect(raccoonTurnTitle(undefined)).toBeUndefined()
  })

  it('没有 user 消息（只有 system/assistant）⇒ undefined', () => {
    expect(raccoonTurnTitle([
      { role: 'system', content: text('system') },
      { role: 'assistant', content: text('answer') },
    ])).toBeUndefined()
  })

  it('自定义 maxChars 生效', () => {
    expect(raccoonTurnTitle([user(text('一二三四五六七八九十'))], 5)).toBe('一二三四五')
  })
})