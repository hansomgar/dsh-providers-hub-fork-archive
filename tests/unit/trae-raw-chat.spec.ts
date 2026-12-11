import { describe, expect, it } from 'vitest'
import {
  transformToRawChatBody,
  traeRawChatHeaders,
  parseTraeModelList,
  deriveRawSessionId,
  TRAE_RAW_CHAT_PATH,
  TRAE_RAW_CHAT_FALLBACK_PATH,
  type TraeCredential,
} from '../../src/trae.js'
import { TRAE } from '../../src/trae-product.js'

function makeCredential(overrides: Partial<TraeCredential> = {}): TraeCredential {
  return {
    access_token: 'AT', refresh_token: 'RT', expires_at: String(Date.now() + 3_600_000),
    uid: '797576014600356', nickname: '测试', machine_id: 'a'.repeat(32), device_id: 'c'.repeat(32),
    ...overrides,
  }
}
const META = { configName: 'DeepSeek-V4-Flash', rawModelName: 'DeepSeek-V4-Flash__dev', configSource: 1 }

describe('TRAE llm_raw_chat 端点常量', () => {
  it('raw-v2 与 v1 回退路径正确', () => {
    expect(TRAE_RAW_CHAT_PATH).toBe('/api/ide/v2/llm_raw_chat')
    expect(TRAE_RAW_CHAT_FALLBACK_PATH).toBe('/api/ide/v1/llm_raw_chat')
  })
})

describe('transformToRawChatBody · 模型字段', () => {
  it('注入 config_name / model_name(__dev) / config_source', () => {
    const body = transformToRawChatBody({ model: 'x', messages: [{ role: 'user', content: 'hi' }] }, META)
    expect(body.config_name).toBe('DeepSeek-V4-Flash')
    expect(body.model_name).toBe('DeepSeek-V4-Flash__dev')
    expect(body.config_source).toBe(1)
  })
  it('config_source 逐模型（=3 不被硬编码成 1）', () => {
    const body = transformToRawChatBody({ model: 'x', messages: [] }, { configName: 'glm-5.3-flash', configSource: 3 })
    expect(body.config_source).toBe(3)
  })
  it('缺 rawModelName 回退 configName + __dev', () => {
    const body = transformToRawChatBody({ model: 'x', messages: [] }, { configName: 'glm-5' })
    expect(body.model_name).toBe('glm-5__dev')
  })
  it('conversation_id / session_id 为非空字符串', () => {
    const body = transformToRawChatBody({ model: 'x', messages: [] }, META)
    expect(typeof body.conversation_id).toBe('string')
    expect((body.conversation_id as string).length).toBeGreaterThan(0)
    expect(typeof body.session_id).toBe('string')
  })
  it('stream 强制 true；body 不含 function / model 字段', () => {
    const body = transformToRawChatBody({ model: 'x', function: 'solo_work_lite', messages: [] }, META)
    expect(body.stream).toBe(true)
    expect(body.function).toBeUndefined()
    expect(body.model).toBeUndefined()
  })
})

describe('transformToRawChatBody · 消息/tools/思考', () => {
  it('assistant tool_calls 保留 function（不是 function_call），arguments 字符串', () => {
    const body = transformToRawChatBody({
      model: 'x',
      messages: [{ role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read', arguments: { path: 'a' } } }] }],
    }, META)
    const tc = (body.messages as any[])[0].tool_calls[0]
    expect(tc.function.name).toBe('read')
    expect(tc.function.arguments).toBe('{"path":"a"}')
    expect(tc.function_call).toBeUndefined()
  })
  it('空名字 tool_call 被剔除', () => {
    const body = transformToRawChatBody({
      model: 'x',
      messages: [{ role: 'assistant', content: 'x', tool_calls: [{ id: 'c1', type: 'function', function: { name: '', arguments: '{}' } }] }],
    }, META)
    expect((body.messages as any[])[0].tool_calls).toBeUndefined()
  })
  it('tools.parameters 序列化为字符串', () => {
    const body = transformToRawChatBody({
      model: 'x', messages: [], tools: [{ type: 'function', function: { name: 'f', parameters: { type: 'object' } } }],
    }, META)
    expect(typeof (body.tools as any[])[0].function.parameters).toBe('string')
  })
  it('reasoning_effort_level 下发；缺省不发', () => {
    expect(transformToRawChatBody({ model: 'x', messages: [] }, META, 'high').reasoning_effort_level).toBe('high')
    expect(transformToRawChatBody({ model: 'x', messages: [] }, META).reasoning_effort_level).toBeUndefined()
  })
  it('Max 字段透传（model_selection_strategy/context_window_size 等）', () => {
    const body = transformToRawChatBody({
      model: 'x', messages: [], model_selection_strategy: 'max', context_window_size: 1000000, mode_type: 2, max_tokens: 384000,
    }, META)
    expect(body.model_selection_strategy).toBe('max')
    expect(body.context_window_size).toBe(1000000)
    expect(body.mode_type).toBe(2)
    expect(body.max_tokens).toBe(384000)
  })
  it('默认钉 model_selection_strategy=manual（不设会更易提前停）；Max 覆盖为 max', () => {
    expect(transformToRawChatBody({ model: 'x', messages: [] }, META).model_selection_strategy).toBe('manual')
    expect(transformToRawChatBody({ model: 'x', messages: [], model_selection_strategy: 'max' }, META).model_selection_strategy).toBe('max')
  })
})

describe('traeRawChatHeaders · IDE 专属头', () => {
  it('X-App-Function / X-Ide-Function = 通道', () => {
    const h = traeRawChatHeaders(makeCredential(), TRAE, 'chat_v3')
    expect(h['X-App-Function']).toBe('chat_v3')
    expect(h['X-Ide-Function']).toBe('chat_v3')
  })
  it('空通道回退 chat_v3', () => {
    expect(traeRawChatHeaders(makeCredential(), TRAE, '')['X-App-Function']).toBe('chat_v3')
  })
  it('IDE 版本 3.4.4 / desktop 通道 / stable', () => {
    const h = traeRawChatHeaders(makeCredential(), TRAE, 'chat_v3')
    expect(h['X-Ide-Version']).toBe('3.4.4')
    expect(h['X-App-Version']).toBe('3.4.4')
    expect(h['X-Plugin-Channel']).toBe('desktop')
    expect(h['X-Ide-Version-Type']).toBe('stable')
  })
  it('删 X-Uid；保留 Cloud-IDE-JWT 与设备头官方形状', () => {
    const h = traeRawChatHeaders(makeCredential(), TRAE, 'chat_v3')
    expect(h['X-Uid']).toBeUndefined()
    expect(h.Authorization).toBe('Cloud-IDE-JWT AT')
    expect(h['X-Device-Id']).toMatch(/^\d{15}$/)
    expect(h['X-Machine-Id']).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe('目录解析 · configSource / rawModelName', () => {
  it('提取 config_source 与 __dev model_name', () => {
    const models = parseTraeModelList({
      config_info_list: [{
        config_name: 'DeepSeek-V4-Flash', config_source: 1, usage: 'chat_completion',
        display_config: { display_name: 'DeepSeek-V4-Flash' },
        model_detail_list: [{ model_name: 'DeepSeek-V4-Flash__dev', max_tokens: 16000 }],
      }],
    })
    expect(models[0].configSource).toBe(1)
    expect(models[0].rawModelName).toBe('DeepSeek-V4-Flash__dev')
  })
  it('config_source=3 不被丢成 1', () => {
    const models = parseTraeModelList({
      config_info_list: [{
        config_name: 'glm-5.3-flash', config_source: 3, usage: 'chat_completion',
        model_detail_list: [{ model_name: 'glm-5.3-flash', max_tokens: 128000 }],
      }],
    })
    expect(models[0].configSource).toBe(3)
    expect(models[0].rawModelName).toBe('glm-5.3-flash')
  })
})

describe('deriveRawSessionId · 稳定 session_id', () => {
  it('同一 dshSessionId 派生同一个 id（跨账号共享也稳定）', () => {
    expect(deriveRawSessionId('sess-1')).toBe(deriveRawSessionId('sess-1'))
  })
  it('不同 dshSessionId 派生不同 id', () => {
    expect(deriveRawSessionId('sess-1')).not.toBe(deriveRawSessionId('sess-2'))
  })
  it('返回 uuid v4 形状', () => {
    expect(deriveRawSessionId('sess-abc')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })
  it('空/undefined 回退每请求新 uuid（不固定）', () => {
    const a = deriveRawSessionId(undefined)
    const b = deriveRawSessionId('')
    expect(a).not.toBe(b)
    expect(a).toMatch(/^[0-9a-f-]{36}$/)
  })
  it('transformToRawChatBody 用传入的稳定 sessionId', () => {
    const sid = deriveRawSessionId('sess-fixed')
    const body = transformToRawChatBody({ model: 'x', messages: [] }, { configName: 'DeepSeek-V4-Flash' }, undefined, sid)
    expect(body.session_id).toBe(sid)
    expect(body.conversation_id).toBe(sid)
  })
  it('不传 sessionId 时回退每请求新 uuid', () => {
    const a = transformToRawChatBody({ model: 'x', messages: [] }, { configName: 'DeepSeek-V4-Flash' })
    const b = transformToRawChatBody({ model: 'x', messages: [] }, { configName: 'DeepSeek-V4-Flash' })
    expect(a.session_id).not.toBe(b.session_id)
  })
})