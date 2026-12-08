// translate-engine.js「关闭思考/推理」自适应降级的等价性测试
//
// 各家 OpenAI 兼容接口的思考开关名字互不相同,而严格校验的接口(OpenAI 官方)遇到不认识的
// 字段会直接 400。这里钉死四件事:
//   ① 被 400/422 拒绝时能自动换下一档,全部被拒也还能退回不带扩展字段的原始请求体;
//   ② 401/403/坏响应这类与档位无关的错误不许换档(换了救不回来,还会把真实错误淹没);
//   ③ 请求成功但回复里仍带着思考内容(参数被默默忽略),也要继续换下一档;
//   ④ 记住上次成功的档位,别让每条文本都从第一档重试;
//   ⑤ 记忆按「接口地址+模型」区分,换一家配置不会串档。
//
// 运行:node tests/thinking-off-test.mjs   (退出码 0 = 通过)
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('  ok   - ' + name); }
  else { fail++; console.log('  FAIL - ' + name); }
}

// 假 fetch:把每次请求体记下来,由 respond(第几次) 决定回什么
let calls = [];
function reply(text) { return { choices: [{ message: { role: 'assistant', content: text } }] }; }
function okReply(text) { return { status: 200, payload: reply(text) }; }
// 还有一类接口:不认识的字段不报错,直接默默忽略。请求成功,回复里却照旧带着思考内容
function thinkReply(text) {
  const payload = reply(text);
  payload.choices[0].message.reasoning_content = '先想一下…';
  return { status: 200, payload: payload };
}
function errReply(status) { return { status: status, payload: { error: { message: 'rejected' } } }; }
let respond = function () { return okReply('x'); };

function reset() {
  calls = [];
  respond = function () { return okReply('x'); };
}

const sandbox = { console, URL, Promise, AbortController };
// 引擎内部每次请求都会起一个 20s 超时定时器,响应体没被读的错误分支不会清它;
// 测试进程不该为这 20s 干等,所以让定时器 unref(clearTimeout 仍能正常清)
sandbox.setTimeout = function (fn, ms) {
  const t = setTimeout(fn, ms);
  if (t && typeof t.unref === 'function') t.unref();
  return t;
};
sandbox.clearTimeout = clearTimeout;
sandbox.fetch = function (url, init) {
  const body = JSON.parse(init.body);
  calls.push({ url: url, body: body, headers: init.headers });
  const r = respond(calls.length, body, url);
  // 与真实 Response 同形:fetchWithTimeout 会读 ok/status/url 并包装 json/text
  return Promise.resolve({
    ok: r.status >= 200 && r.status < 300,
    status: r.status,
    url: url,
    json: function () { return Promise.resolve(r.payload); },
    text: function () { return Promise.resolve(JSON.stringify(r.payload)); }
  });
};
sandbox.window = sandbox;
sandbox.self = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(readFileSync(join(root, 'translate-engine.js'), 'utf8'), sandbox, { filename: 'translate-engine.js' });

const TE = sandbox.TranslateEngine;
ok(!!TE && !!TE.ENGINES.custom, 'TranslateEngine 与 custom 引擎仍挂到全局');

function configure(url, model) {
  TE.setSettings('custom', { url: url, key: 'sk-test', model: model, prompt: '' });
}
function translate(text) { return TE.translateText(text, 'en', 'zh-CN'); }
function keysOf(obj) { return Object.keys(obj).sort().join(','); }
function rejection(p) {
  return p.then(function () { return null; }, function (err) { return err; });
}

console.log('1. 默认档:首个请求就带 thinking:{type:disabled},其余字段原样保留');
await (async function () {
  reset();
  configure('https://a.example/v1', 'probe-a');
  respond = function () { return okReply('译文A'); };
  const out = await translate('hello');
  ok(out === '译文A', '取到 choices[0].message.content 作为译文');
  ok(calls.length === 1, '首次探测只发一次请求(' + calls.length + ')');
  const b = calls[0].body;
  ok(JSON.stringify(b.thinking) === JSON.stringify({ type: 'disabled' }),
    '首个请求体带 thinking:{type:"disabled"}(DeepSeek / 智谱口径)');
  ok(b.enable_thinking === undefined && b.reasoning === undefined,
    '不会同时塞入其他厂商的开关字段(严格校验的接口会因此 400)');
  ok(b.model === 'probe-a' && b.temperature === 0.3, 'model 与 temperature 未被改动');
  ok(Array.isArray(b.messages) && b.messages.length === 2 &&
    b.messages[0].role === 'system' && b.messages[1].role === 'user' && b.messages[1].content === 'hello',
    'messages 仍是 system + user 两条');
  ok(calls[0].url === 'https://a.example/v1/chat/completions', '接口地址仍是 <url>/chat/completions');
  ok(calls[0].headers.Authorization === 'Bearer sk-test', 'Authorization 头照旧');
})();

console.log('2. 档位记忆:探测出可用档位后,后续只发那一档');
await (async function () {
  reset();
  configure('https://a.example/v1', 'probe-a2');
  respond = function (n) { return n === 1 ? errReply(400) : okReply('译文A2'); };
  const first = await translate('world');
  ok(first === '译文A2', '首次翻译在换档后拿到译文');
  ok(calls.length === 2, '首次探测付了一次 400(请求数 ' + calls.length + ')');

  reset();
  respond = function () { return okReply('译文A3'); };
  const second = await translate('again');
  ok(second === '译文A3', '第二次翻译正常返回');
  ok(calls.length === 1, '记住档位后不再从第一档重试(请求数 ' + calls.length + ')');
  ok(calls[0].body.enable_thinking === false && calls[0].body.thinking === undefined,
    '直接发上次成功的档位(enable_thinking:false),不重复付一次 400');
})();

console.log('3. 400 被拒:自动降级到下一档并记住它');
await (async function () {
  reset();
  configure('https://a.example/v1', 'probe-b');
  respond = function (n) { return n === 1 ? errReply(400) : okReply('译文B'); };
  const out = await translate('hi');
  ok(out === '译文B', '降级后拿到译文');
  ok(calls.length === 2, '被拒一次即换档(共 ' + calls.length + ' 次请求)');
  ok(JSON.stringify(calls[0].body.thinking) === JSON.stringify({ type: 'disabled' }), '第一次仍先试 thinking 档');
  ok(calls[1].body.enable_thinking === false && calls[1].body.thinking === undefined,
    '第二次换成 enable_thinking:false 档');
  ok(calls[1].body.model === 'probe-b' && calls[1].body.messages[1].content === 'hi',
    '换档时请求体其余内容(模型/原文)不丢');
})();

console.log('4. 422 同样视为「参数不被接受」,可以换档');
await (async function () {
  reset();
  configure('https://a.example/v1', 'probe-c');
  respond = function (n) { return n === 1 ? errReply(422) : okReply('译文C'); };
  const out = await translate('hi');
  ok(out === '译文C' && calls.length === 2, '422 后换档成功(请求数 ' + calls.length + ')');
})();

console.log('5. 认证类错误不降级:401/403 与档位无关,原样抛出');
await (async function () {
  reset();
  configure('https://a.example/v1', 'probe-d');
  respond = function () { return errReply(401); };
  const err = await rejection(translate('hi'));
  ok(!!err && err.code === 'HTTP_401', '401 原样抛出 HTTP_401');
  ok(calls.length === 1, '401 不触发换档(请求数 ' + calls.length + ')');

  reset();
  configure('https://a.example/v1', 'probe-e');
  respond = function () { return errReply(403); };
  const err2 = await rejection(translate('hi'));
  ok(!!err2 && err2.code === 'HTTP_403', '403 原样抛出 HTTP_403');
  ok(calls.length === 1, '403 不触发换档(请求数 ' + calls.length + ')');
})();

console.log('6. 所有关思考档位都被拒:退回不带任何扩展字段的原始请求体');
await (async function () {
  reset();
  configure('https://a.example/v1', 'probe-f');
  respond = function (n) { return n < 8 ? errReply(400) : okReply('译文F'); };
  const out = await translate('hi');
  ok(out === '译文F', '兜底档也能翻出结果');
  ok(calls.length === 8, '依次试了 8 档(请求数 ' + calls.length + ')');
  ok(keysOf(calls[7].body) === 'messages,model,temperature',
    '最后一档只有 model/messages/temperature(实际 ' + keysOf(calls[7].body) + ')');
  const labelOf = function (b) {
    if (b.thinking) return 'thinking';
    if (b.enable_thinking === false) return 'enable_thinking';
    if (b.chat_template_kwargs) return 'chat_template_kwargs';
    if (b.reasoning && b.reasoning.effort) return 'reasoning_effort:' + b.reasoning.effort;
    if (b.reasoning) return 'reasoning_enabled';
    if (b.reasoning_effort) return 'reasoning_effort_top:' + b.reasoning_effort;
    return 'bare';
  };
  ok(JSON.stringify(calls.map(function (c) { return labelOf(c.body); })) === JSON.stringify([
    'thinking', 'enable_thinking', 'chat_template_kwargs',
    'reasoning_effort_top:none', 'reasoning_effort_top:minimal',
    'reasoning_effort:none', 'reasoning_enabled', 'bare'
  ]), '档位顺序固定:' + calls.map(function (c) { return labelOf(c.body); }).join(' → '));
  // 推理模型(GPT-5 / o 系列)只吃默认温度:这两档必须把 temperature 一并摘掉
  ok(calls[3].body.temperature === undefined && calls[4].body.temperature === undefined,
    'reasoning_effort 两档不带 temperature(否则会被 400 挡在思考开关之前)');
  ok(calls[3].body.reasoning_effort === 'none' && calls[4].body.reasoning_effort === 'minimal',
    '两档分别是 effort none(GPT-5.1/Gemini)与 minimal(GPT-5/o 系列)');
  ok(calls[2].body.temperature === 0.3, '前面几档照旧保留 temperature:0.3');
})();

console.log('7. 兜底档也被拒:抛出最后一个 400,不会无限重试');
await (async function () {
  reset();
  configure('https://a.example/v1', 'probe-g');
  respond = function () { return errReply(400); };
  const err = await rejection(translate('hi'));
  ok(!!err && err.code === 'HTTP_400', '最终仍以 HTTP_400 失败');
  ok(calls.length === 8, '只试 8 档就收手(请求数 ' + calls.length + ')');
})();

console.log('8. 坏响应(BAD_RESPONSE)不换档:换档也修不好接口格式');
await (async function () {
  reset();
  configure('https://a.example/v1', 'probe-h');
  respond = function () { return { status: 200, payload: {} }; };
  const err = await rejection(translate('hi'));
  ok(!!err && err.code === 'BAD_RESPONSE', '缺 choices 时抛 BAD_RESPONSE');
  ok(calls.length === 1, '坏响应不触发换档(请求数 ' + calls.length + ')');
})();

console.log('9. 记忆按「接口地址+模型」区分,换一家配置重新探测');
await (async function () {
  reset();
  configure('https://b.example/v1', 'probe-a');
  respond = function () { return okReply('译文B2'); };
  const out = await translate('hi');
  ok(out === '译文B2', '换接口地址后照常工作');
  ok(calls.length === 1, '只探测一次(请求数 ' + calls.length + ')');
  ok(JSON.stringify(calls[0].body.thinking) === JSON.stringify({ type: 'disabled' }),
    '同名模型换了接口地址就重新从第一档探测(记忆不串档)');
})();

console.log('10. 参数被默默忽略:请求成功但回复仍带思考,继续换下一档');
await (async function () {
  reset();
  configure('https://c.example/v1', 'probe-i');
  // 第一档被默默忽略(回复带 reasoning_content),第二档才真的关掉
  respond = function (n) { return n === 1 ? thinkReply('带思考的译文') : okReply('干净译文'); };
  const out = await translate('hi');
  ok(out === '干净译文', '被忽略的档位不算成功,继续试下一档');
  ok(calls.length === 2, '忽略一次就换档(请求数 ' + calls.length + ')');
  ok(calls[1].body.enable_thinking === false, '换到 enable_thinking:false 档');

  reset();
  respond = function () { return okReply('后续译文'); };
  const again = await translate('again');
  ok(again === '后续译文' && calls.length === 1, '记住真正关掉思考的那一档(请求数 ' + calls.length + ')');
  ok(calls[0].body.enable_thinking === false, '后续只发生效档位');
})();

console.log('11. 全都关不掉:最后一档仍带思考也照常返回译文,不再重试');
await (async function () {
  reset();
  configure('https://c.example/v1', 'probe-j');
  respond = function () { return thinkReply('强制思考的译文'); };
  const out = await translate('hi');
  ok(out === '强制思考的译文', '强制思考的模型仍能翻出译文(不强求)');
  ok(calls.length === 8, '试满 8 档就收手(请求数 ' + calls.length + ')');

  reset();
  respond = function () { return thinkReply('强制思考的译文2'); };
  const again = await translate('again');
  ok(again === '强制思考的译文2' && calls.length === 1, '记住最后一档,后续只发一次(请求数 ' + calls.length + ')');
  ok(keysOf(calls[0].body) === 'messages,model,temperature', '后续直接发不带扩展字段的原始请求体');
})();

console.log('12. 缺配置仍在发请求之前拦下');
await (async function () {
  reset();
  TE.setSettings('custom', { url: '', key: '', model: '' });
  const err = await rejection(translate('hi'));
  ok(!!err && err.code === 'MISSING_CONFIG', '缺 URL/Key/模型时抛 MISSING_CONFIG');
  ok(calls.length === 0, '一个请求都不发(请求数 ' + calls.length + ')');
})();

console.log('\n' + pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
