import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { names } from '../core/config.mjs';
import { useMemory } from '../modules/memory/index.mjs';
import { addSharedMovie, memory } from '../modules/memory/repository.mjs';
import { definition as memoryTool } from '../modules/memory/schema.mjs';
import { definition as reminderTool } from '../modules/reminder/index.mjs';
import { manage } from '../modules/reminder/repository.mjs';
import { localTime } from '../modules/reminder/time.mjs';
import { relayCommand } from '../modules/relay/index.mjs';
import { definition as searchTool, search } from '../modules/search/index.mjs';
import { answerText } from '../runtime.mjs';
import { confirmation, isSimpleMovieAdd, lookupEvidence, watchlistCommand } from './receipts.mjs';

const rules = ['common', 'reminder', 'relay', 'memory', 'search'].map(name =>
  readFileSync(new URL(`../../prompts/${name}.md`, import.meta.url), 'utf8')).join('\n');
const confirmOnly = { type: 'boolean', description: '只需单项写入回执（包括先查 ID 再修改）或列出共同待看/已看片单时设 true。多项任务、推荐、解释、指定回复格式时省略。' };
const loopRules = '明确新增一部共同待看电影时，直接 we_memory.save（scope=shared、category=电影、key=片名），不预查。无备注且无需通知时系统自动查重并保留原状态和备注。只需确认时设 confirmOnly=true。查询共同片单只需列片名时用 list，指定 scope、category、status 和 confirmOnly=true。';
const tools = [memoryTool, reminderTool, searchTool].map(({ name, description, parameters }) => ({
  type: 'function', name, description, strict: false,
  parameters: name === searchTool.name ? parameters : { ...parameters, properties: { ...parameters.properties, confirmOnly } }
}));

function matches(value, schema) {
  if (schema.enum && !schema.enum.includes(value)) return false;
  if (schema.type === 'integer') return Number.isSafeInteger(value) && value >= (schema.minimum ?? 0) && value <= (schema.maximum ?? Number.MAX_SAFE_INTEGER);
  if (schema.type === 'array') return Array.isArray(value) && value.length <= 7 && value.every(entry => matches(entry, schema.items));
  if (schema.type === 'string') return typeof value === 'string' && value.length <= (schema.maxLength ?? 500);
  return schema.type === 'boolean' && typeof value === 'boolean';
}

function argumentsFor(call) {
  const schema = tools.find(tool => tool.name === call.name)?.parameters;
  const params = JSON.parse(call.arguments);
  if (!schema || !params || typeof params !== 'object' || Array.isArray(params) ||
      !schema.required.every(key => Object.hasOwn(params, key)) ||
      !Object.entries(params).every(([key, value]) => Object.hasOwn(schema.properties, key) && matches(value, schema.properties[key]))) {
    throw new Error('Invalid tool arguments');
  }
  return params;
}

function completedMovie(text, partner) {
  if (!partner) return;
  const content = text.replace(/[。！!]$/u, '').trim();
  const match = content.match(/^(?:(?:我们|我俩)|我(?:跟|同|与|和|陪|及|、|&|\+)\s*(?<alias>[^，,：:。！？\s]{1,32}?)\s*)?\s*(?:看完了|(?:已|已经)看完了?)\s*(?<title>.+)$/u) ??
    content.match(/^(.+?)(?:我们)?(?:看完了|(?:已经|已)看完了?)$/u) ??
    content.match(/^(?:请)?(?:帮我)?把(.+?)标记为(?:已看|已看完|已完成)$/u);
  if (!match) return;
  if (match.groups?.alias && !names[partner.agent].aliases.includes(match.groups.alias)) return;
  const title = (match.groups?.title ?? match[1]).trim();
  if (!/^(?:《[^《》\n]{1,98}》|[\p{L}\p{N} ·:：()（）-]{1,100})$/u.test(title)) return;
  const key = title.replace(/^《|》$/gu, '').trim();
  if (key.normalize('NFKC').length <= 100) return key;
}

export function createAssistant({ accounts, routes, relay, store, respond, notify, report = () => {} }) {
  const targets = new Map();
  for (const account of accounts) {
    const target = routes.get(account.agent);
    if (!target || target.accountId !== account.accountId || target.to !== account.peer) throw new Error('Binding mismatch');
    const cacheKey = createHash('sha256').update(`we-assistant:v3:${target.owner}`).digest('hex');
    const instructions = `${rules}\n${account.notes ?? ''}\n${loopRules}\n工具失败时如实说明，不假设成功。`;
    targets.set(account.accountId, { ...target, cacheKey, instructions });
  }
  return async ({ accountId, input, signal, reserveTurn, turnId = randomUUID() }) => {
    const target = targets.get(accountId);
    if (!target) throw new Error('Unknown account');
    const turnDeadline = Date.now() + 85_000;
    const command = relayCommand(input.at(-1).content, target);
    if (command?.error) return command.error;
    if (command) {
      reserveTurn();
      const sent = await notify(target.partner, command.message).catch(() => false);
      report({ event: 'relay', sent });
      return sent ? command.success : command.failure;
    }

    const receipt = watchlistCommand(input.at(-1).content, store, target, reserveTurn);
    if (receipt) {
      report({ event: 'watchlist', turnId });
      return receipt;
    }
    const title = completedMovie(input.at(-1).content, target.partner);
    if (title) {
      const match = memory(store, target, { action: 'list', scope: 'shared', category: '电影', key: title });
      if (match.items.length === 1) {
        if (match.items[0].status === 'completed') return `《${title}》已在共同片单中标为已看。`;
        reserveTurn();
        memory(store, target, { action: 'complete', scope: 'shared', id: match.items[0].id });
        report({ event: 'movie_completed' });
        return `已将《${title}》标记为已看。`;
      }
    }

    const searches = new Map();
    const reads = new Map();
    const writes = new Map();
    let lookup;
    const clock = { role: 'developer', content: `当前北京时间：${localTime(Date.now())}。` };
    const messages = [...input.slice(0, -1), clock, input.at(-1)];
    let finish = false;
    for (let round = 0; round < 5; round++) {
      const start = performance.now();
      const finalOnly = finish || round === 4;
      const remaining = turnDeadline - Date.now();
      if (remaining <= 1_000) throw new Error('Turn deadline exceeded');
      let response;
      try {
        response = await respond({ model: 'gpt-6.3-astra', store: false, stream: false,
          reasoning: { effort: 'medium' }, include: ['reasoning.encrypted_content'], instructions: target.instructions,
          prompt_cache_key: target.cacheKey, input: [...messages], tools, parallel_tool_calls: false,
          tool_choice: finalOnly ? 'none' : 'auto' },
          AbortSignal.any([signal, AbortSignal.timeout(Math.min(45_000, remaining))]));
        if (response.status !== 'completed' || !Array.isArray(response.output)) throw new Error('Incomplete response');
      } catch (error) {
        report({ event: 'model_failed', turnId, round, status: error.status, elapsedMs: Math.round(performance.now() - start) });
        if (!round) return '这次没能连接到模型，请稍后再试。';
        throw error;
      }
      report({ event: 'model', turnId, round, elapsedMs: Math.round(performance.now() - start),
        cachedTokens: response.usage?.input_tokens_details?.cached_tokens,
        reasoningTokens: response.usage?.output_tokens_details?.reasoning_tokens,
        inputTokens: response.usage?.input_tokens, outputTokens: response.usage?.output_tokens });
      const calls = response.output.filter(item => item?.type === 'function_call');
      reserveTurn();
      if (!calls.length) return answerText(response);
      if (finalOnly || calls.length !== 1 || !calls[0].call_id) throw new Error('Invalid tool sequence');
      if (turnDeadline - Date.now() < 3_000) throw new Error('Turn deadline exceeded');
      const [call] = calls;
      messages.push(...response.output.filter(item => item.type !== 'reasoning' || item.encrypted_content));
      let output;
      const toolStart = performance.now();
      try {
        signal.throwIfAborted();
        const { confirmOnly: direct, ...params } = argumentsFor(call);
        const key = JSON.stringify([call.name, Object.entries(params).sort()]);
        const readOnly = ['list', 'search'].includes(params.action);
        const results = readOnly ? reads : writes;
        if (results.has(key)) {
          output = results.get(key);
          finish = true;
          report({ event: 'tool_reused', turnId, name: call.name, action: params.action });
        } else {
          let result;
          if (call.name === 'we_search') {
            finish = true;
            result = await search({ ...relay, params, signal, target, runId: turnId }, searches);
          } else if (call.name === 'we_memory' && isSimpleMovieAdd(params)) {
            result = addSharedMovie(store, target, params.key);
          } else {
            result = call.name === 'we_memory' ? await useMemory(store, target, params, notify) : manage(store, target, params);
          }
          if (!readOnly) reads.clear();
          if (round === 0 && readOnly) lookup = lookupEvidence(call.name, params, result);
          output = JSON.stringify(result);
          results.set(key, output);
          const reply = direct && confirmation(call.name, params, result, target, round, lookup);
          report({ event: 'tool', turnId, name: call.name, action: params.action, ok: true, direct: Boolean(reply),
            elapsedMs: Math.round(performance.now() - toolStart) });
          if (reply) return reply;
        }
      } catch {
        report({ event: 'tool', turnId, ok: false, elapsedMs: Math.round(performance.now() - toolStart) });
        output = JSON.stringify({ error: '工具未能确认完成，不能声称成功，不要重复操作。查证失败时说明未能核实。' });
      }
      messages.push({ type: 'function_call_output', call_id: call.call_id, output });
    }
  };
}
