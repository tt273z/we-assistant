import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { parseUpdates } from './runtime.mjs';

const defaultHost = 'https://ilinkai.weixin.qq.com';
const baseInfo = { channel_version: '2.4.10', bot_agent: 'WeAssistant/3.0' };
const appHeaders = { 'iLink-App-Id': 'bot', 'iLink-App-ClientVersion': String((2 << 16) | (4 << 8) | 10) };

function endpoint(baseUrl) {
  const url = new URL(baseUrl);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error('Invalid API URL');
  return url.href.replace(/\/+$/, '');
}

function weixinHost(baseUrl = defaultHost) {
  const url = new URL(endpoint(baseUrl));
  if (url.port || url.pathname !== '/' || !url.hostname.endsWith('.weixin.qq.com')) throw new Error('Invalid Weixin host');
  return url.origin;
}

function postHeaders() {
  const uin = Buffer.from(String(randomBytes(4).readUInt32BE())).toString('base64');
  return { ...appHeaders, 'Content-Type': 'application/json', AuthorizationType: 'ilink_bot_token', 'X-WECHAT-UIN': uin };
}

export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export async function readLimited(response, limit = MAX_RESPONSE_BYTES) {
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel?.();
    throw Object.assign(new Error('Upstream response too large'), { code: 'TOO_LARGE' });
  }
  if (!response.body?.getReader) {
    if (typeof response.text === 'function') {
      const raw = await response.text();
      if (Buffer.byteLength(raw, 'utf8') > limit) throw Object.assign(new Error('Upstream response too large'), { code: 'TOO_LARGE' });
      return raw;
    }
    return JSON.stringify(await response.json());
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        throw Object.assign(new Error('Upstream response too large'), { code: 'TOO_LARGE' });
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock?.();
  }
  return Buffer.concat(chunks, total).toString('utf8');
}

async function request(url, options) {
  const response = await fetch(url, { ...options, redirect: 'error' });
  if (!response.ok) {
    await response.body?.cancel();
    throw Object.assign(new Error('Upstream HTTP error'), { status: response.status });
  }
  const raw = await readLimited(response);
  if (!raw && url.endsWith('/sendtyping')) return {};
  return parseUpdates(raw);
}

export function createResponses(baseUrl, key) {
  const url = `${endpoint(baseUrl)}/responses`;
  if (!key?.trim()) throw new Error('Missing model credential');
  return (body, signal) => request(url, { method: 'POST', signal, body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` } });
}

export function createWeixin({ token, baseUrl }) {
  const host = weixinHost(baseUrl);
  if (!token?.trim()) throw new Error('Missing Weixin credential');
  let expired = false;
  return async (method, body, signal) => {
    if (!['getupdates', 'sendmessage', 'getconfig', 'sendtyping', 'msg/notifystart', 'msg/notifystop'].includes(method)) throw new Error('Unexpected method');
    if (expired) throw Object.assign(new Error('Weixin session expired'), { code: 'EXPIRED' });
    const response = await request(`${host}/ilink/bot/${method}`, {
      method: 'POST', signal, headers: { ...postHeaders(), Authorization: `Bearer ${token}` },
      body: JSON.stringify({ ...body, base_info: baseInfo })
    });
    if (method !== 'getconfig' && method !== 'sendtyping') expired ||= response?.ret === -14 || response?.errcode === -14;
    return response;
  };
}

export async function login(display, readCode) {
  const qr = await request(`${defaultHost}/ilink/bot/get_bot_qrcode?bot_type=3`, {
    method: 'POST', headers: postHeaders(), body: JSON.stringify({ local_token_list: [] }), signal: AbortSignal.timeout(15_000)
  });
  if (!qr.qrcode || !qr.qrcode_img_content) throw new Error('Missing QR code');
  display(qr.qrcode_img_content);
  let host = defaultHost;
  let code;
  const deadline = AbortSignal.timeout(300_000);
  while (!deadline.aborted) {
    const params = new URLSearchParams({ qrcode: qr.qrcode });
    if (code) params.set('verify_code', code);
    const timeout = AbortSignal.timeout(35_000);
    const result = await request(`${host}/ilink/bot/get_qrcode_status?${params}`, {
      headers: appHeaders, signal: AbortSignal.any([timeout, deadline])
    }).catch(error => {
      if (timeout.aborted) return { status: 'wait' };
      throw error;
    });
    code = undefined;
    if (result.status === 'confirmed') {
      if (!result.ilink_bot_id || !result.ilink_user_id || !result.bot_token) throw new Error('Incomplete binding');
      return { accountId: result.ilink_bot_id.toLowerCase().replace(/[^a-z0-9_-]+/g, '-'),
        peer: result.ilink_user_id, token: result.bot_token, baseUrl: weixinHost(result.baseurl || host) };
    }
    if (result.status === 'scaned_but_redirect') host = weixinHost(`https://${result.redirect_host}`);
    else if (result.status === 'need_verifycode') code = await readCode(deadline);
    else if (!['wait', 'scaned'].includes(result.status)) throw new Error('Binding failed or expired');
    await delay(1000, undefined, { signal: deadline });
  }
  throw new Error('Login expired');
}
