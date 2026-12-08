// custom-profiles.js(自定义引擎的多套配置档案)的等价性测试
//
// 这家档案表是「换一家不用删掉重填」的唯一数据来源:解析坏掉 = 用户的全部配置消失,
// 选择键错位 = 引擎悄悄用上一家的 Key 发请求,新建档案锁死 = 界面上无处可填。
// 所以下面逐条钉死这些口径。
//
// 运行:node tests/custom-profiles-test.mjs   (退出码 0 = 通过)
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

// 与扩展页面一致:经典脚本 + 全局 window/self
const sandbox = { console, URL };
sandbox.window = sandbox;
sandbox.self = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(readFileSync(join(root, 'custom-profiles.js'), 'utf8'), sandbox, { filename: 'custom-profiles.js' });

const CP = sandbox.CustomProfiles;
ok(!!CP, 'CustomProfiles 已挂到全局');
ok(CP.LIST_KEY === 'trans.custom.profiles', '档案表键是 trans.custom.profiles');
ok(CP.ACTIVE_KEY === 'trans.custom.active', '选择键是 trans.custom.active');

// 与 translate-engine.js 里 custom 引擎的字段定义同形(id + 存储键)
const FIELDS = [
  { id: 'url', key: 'trans.custom.url' },
  { id: 'key', key: 'trans.custom.key' },
  { id: 'model', key: 'trans.custom.model' },
  { id: 'prompt', key: 'trans.custom.prompt' }
];

console.log('1. parse:坏值退化成空表,好值原样保留');
ok(JSON.stringify(CP.parse(null)) === '[]', 'null(从未存过)解析为空表');
ok(JSON.stringify(CP.parse('')) === '[]', '空串解析为空表');
ok(JSON.stringify(CP.parse('not json')) === '[]', '非 JSON 解析为空表(不抛)');
ok(JSON.stringify(CP.parse('{"a":1}')) === '[]', 'JSON 对象(不是数组)解析为空表');
ok(JSON.stringify(CP.parse('[null, 3, "x"]')) === '[]', '数组里的脏元素被丢掉');
ok(JSON.stringify(CP.parse('[{"id":"p1","url":"u","key":"k","model":"m","prompt":""}]')) ===
  JSON.stringify([{ id: 'p1', url: 'u', key: 'k', model: 'm', prompt: '' }]),
  '存的字段原样读回');
ok(CP.parse('[{"id":"p1"},{"id":"p1","model":"second"}]').length === 1, '重复 id 只留第一条');
ok(CP.parse('[{"id":"p1","key":123}]')[0].key === '', '非字符串字段按空值收');

console.log('2. serialize/upsert/remove:增删都保持一张完好的表');
const a = { id: 'p1', url: 'https://a.example/v1', key: 'ka', model: 'model-a', prompt: '' };
const b = { id: 'p2', url: 'https://b.example/v1', key: 'kb', model: 'model-b', prompt: 'p' };
let list = CP.upsert(CP.upsert([], a), b);
ok(list.length === 2, '两次 upsert 得到两条档案');
ok(JSON.stringify(CP.parse(CP.serialize(list))).length === JSON.stringify(list).length ||
   CP.parse(CP.serialize(list)).length === list.length, 'serialize→parse 往返不丢条数');
ok(CP.upsert(list, { id: 'p1', url: 'https://a2.example/v1', key: 'ka2', model: 'm2', prompt: '' })
  .filter((p) => p.id === 'p1').length === 1, 'upsert 同 id 是替换而不是追加');
ok(CP.upsert(list, { id: 'p1', model: 'm2' }).length === 2, '替换不会让档案数量漂移');
ok(CP.find(list, 'p2').model === 'model-b', 'find 能按 id 取出档案');
ok(CP.find(list, 'nope') === null, 'find 不存在的 id 返回 null');
ok(CP.remove(list, 'p1').length === 1 && CP.remove(list, 'p1')[0].id === 'p2', 'remove 只删指定档案');
ok(CP.remove(list, 'nope').length === 2, 'remove 不存在的 id 什么都不动');

console.log('3. mintId:新 id 不与现有档案相撞');
const m1 = CP.mintId([]);
ok(typeof m1 === 'string' && m1.length > 0, '空表也能造出 id');
ok(CP.mintId(CP.upsert([], { id: m1 })) !== m1, '撞上已有 id 时会另造一个');
ok(CP.mintId([{ id: m1 }, { id: m1 + '-2' }]) !== m1 &&
   CP.mintId([{ id: m1 }, { id: m1 + '-2' }]) !== m1 + '-2', '连号冲突也不会重号');

console.log('4. activeOf:选择键失效时退回第一条,绝不悬空');
ok(CP.activeOf('p2', list) === 'p2', '选择键指向存在的档案时原样返回');
ok(CP.activeOf('gone', list) === 'p1', '选择键指向已删除的档案时退回第一条');
ok(CP.activeOf(null, list) === 'p1', '从未存过选择键时用第一条');
ok(CP.activeOf('', []) === '', '没有档案时返回空串(调用方据此初始化)');
ok(CP.activeOf('x', CP.remove(list, 'p1')) === 'p2', '删掉第一条后,退回的是剩下那一条');

console.log('5. label:下拉里要能一眼分开两家');
ok(CP.label({ id: 'p1', name: '公司账号', model: 'deepseek-chat', url: 'https://a.example/v1' }, 'fb') === '公司账号',
  '用户起了名字就显示名字(优先级最高)');
ok(CP.label({ id: 'p1', name: '  ', model: 'deepseek-chat', url: 'https://a.example/v1' }, 'fb') === 'deepseek-chat',
  '名字只有空白字符时当作没起名');
ok(CP.label({ id: 'p1', model: 'deepseek-chat', url: 'https://api.deepseek.com/v1' }, 'fb') === 'deepseek-chat',
  '没起名时用模型名(所以名字会随模型变化)');
ok(CP.label({ id: 'p1', model: '', url: 'https://api.openai.com/v1' }, 'fb') === 'api.openai.com',
  '没填模型名时退化到域名(同域名不同家才分不开)');
ok(CP.label({ id: 'p1', model: '', url: '' }, 'fb') === 'fb', '什么都没有时用兜底文案');
ok(CP.label({ id: 'p1', model: '', url: 'not a url' }, 'fb') === 'fb', 'URL 不合法也不抛,退回兜底文案');
ok(CP.label(null, 'fb') === 'fb', '没有档案时用兜底文案');

console.log('6. capture/mirrorOf:档案表与 trans.custom.* 镜像键互通');
const fakeStorage = {
  'trans.custom.url': 'https://api.deepseek.com/v1',
  'trans.custom.key': 'sk-seed',
  'trans.custom.model': 'deepseek-chat'
};
const captured = CP.capture(FIELDS, (key) => fakeStorage[key] || '');
ok(captured.url === 'https://api.deepseek.com/v1' && captured.key === 'sk-seed' &&
   captured.model === 'deepseek-chat' && captured.prompt === '',
  'capture 把存量镜像键收成一条档案(缺的那项为空串)');
ok(Object.keys(captured).length === 4, 'capture 的键就是引擎字段的 4 个 id');
const mirrored = CP.mirrorOf(FIELDS, Object.assign({ id: 'p9' }, captured));
ok(mirrored['trans.custom.url'] === 'https://api.deepseek.com/v1' &&
   mirrored['trans.custom.key'] === 'sk-seed' &&
   mirrored['trans.custom.model'] === 'deepseek-chat' &&
   mirrored['trans.custom.prompt'] === '',
  'mirrorOf 把档案投影成引擎认的那 4 个键');
ok(CP.mirrorOf(FIELDS, null)['trans.custom.key'] === '', 'mirrorOf(null) 把镜像键清空(不会残留上一家的 Key)');

console.log('7. isBlank:空档案靠它认出来,免得连点新建堆一串「未命名配置」');
ok(CP.isBlank(null) === true, '没有档案算空');
ok(CP.isBlank({ id: 'p1' }) === true, '只有 id、四项全空算空');
ok(CP.isBlank({ id: 'p1', url: '', key: '', model: '', prompt: '' }) === true, '四项全空串算空');
ok(CP.isBlank({ id: 'p1', url: 'https://a.example/v1' }) === false, '只填了地址就不算空');
ok(CP.isBlank({ id: 'p1', key: 'sk-x' }) === false, '只填了 Key 就不算空');
ok(CP.isBlank({ id: 'p1', prompt: '  ' }) === true, '只有空白字符仍算空(store 侧已 trim,这里兜一层)');
ok(CP.isBlank(CP.upsert([], { id: 'p1' })[0]) === true, 'upsert 落盘的空档案依旧被认出是空');
ok(CP.isBlank({ id: 'p1', name: '我的配置' }) === true, '只起了名字、没填配置仍算空(否则起名就能占位)');
ok(CP.isBlank({ id: 'p1', name: '我的配置', url: 'https://a.example/v1' }) === false, '起了名字又填了地址才算有内容');
ok(CP.isBlank({ id: 'p1', name: '我的配置', key: '  ', model: '', prompt: '' }) === true,
  '名字之外的字段全是空白,依旧算空');

console.log('8. name:名字是档案自己的字段,不进 trans.custom.* 镜像键');
const named = { id: 'p3', name: '公司账号', url: 'https://c.example/v1', key: 'kc', model: 'model-c', prompt: '' };
ok(CP.parse(CP.serialize([named]))[0].name === '公司账号', 'name 能被读回(parse 不丢未知字段)');
ok(CP.upsert([], named)[0].name === '公司账号', 'upsert 一路带着 name');
ok(CP.parse(CP.serialize(CP.upsert([], named)))[0].name === '公司账号', '往返序列化后名字仍在');
ok(CP.upsert(list, { id: 'p1', name: '改过名' }).filter((p) => p.id === 'p1')[0].name === '改过名',
  'upsert 同 id 时名字也跟着换');
const mirrorNamed = CP.mirrorOf(FIELDS, named);
ok(!('name' in mirrorNamed), 'mirrorOf 不会把 name 塞进镜像键(引擎不认识它)');
ok(Object.keys(mirrorNamed).length === 4, '镜像键仍是 4 个(与引擎字段一一对应)');
const captured2 = CP.capture(FIELDS, (key) => fakeStorage[key] || '');
ok(!('name' in captured2), 'capture 只收引擎字段,不凭空造出 name');
ok(CP.parse('[{"id":"p1","name":123}]')[0].name === '', '非字符串的名字按空值收');

console.log('\n' + pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);
