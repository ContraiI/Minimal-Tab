// 自定义 (OpenAI 兼容) 引擎的多套配置档案
//
// 存储契约(两把键,都在 localStorage;syncTransToStorage 把 'trans.' 前缀整体镜像到
// chrome.storage.local,所以后台与内容脚本也看得到):
//   trans.custom.profiles  JSON 数组,每条 { id, name, url, key, model, prompt }
//   trans.custom.active    当前使用中的档案 id
// 引擎真正读取的仍是 trans.custom.url / key / model / prompt 这组镜像键:侧栏在切换档案、
// 确定保存时把选中档案的字段投影过去。这样「多家配置」对 translate-engine.js 与
// background.js 就是透明的,不用为它改引擎契约。
// name 是档案自己的显示名(用户起的名字),引擎不认识它,所以**没有**对应的镜像键,
// 只随档案表一起存取与备份。
//
// 本文件只做数据整理:不碰 DOM、不碰 storage,便于单测复用。
// 经典脚本(IIFE 挂 window.CustomProfiles),与 translate-engine.js 同一加载方式。
(function (root) {
  'use strict';

  var LIST_KEY = 'trans.custom.profiles';
  var ACTIVE_KEY = 'trans.custom.active';

  // 非字符串一律按空值收(备份被人改坏也不该把 render 搞崩)
  function str(value) {
    return typeof value === 'string' ? value : '';
  }

  function copyProfile(profile) {
    var out = { id: profile.id };
    Object.keys(profile).forEach(function (key) {
      if (key !== 'id') out[key] = str(profile[key]);
    });
    return out;
  }

  // 解析存量 JSON:坏值(非 JSON / 非数组)退化成空表,重复 id 只留第一条
  function parse(raw) {
    var list;
    try { list = JSON.parse(raw); } catch (e) { return []; }
    if (!Array.isArray(list)) return [];
    var seen = {};
    var out = [];
    list.forEach(function (profile) {
      if (!profile || typeof profile !== 'object') return;
      if (typeof profile.id !== 'string' || !profile.id) return;
      if (seen[profile.id]) return;
      seen[profile.id] = true;
      out.push(copyProfile(profile));
    });
    return out;
  }

  function serialize(list) {
    return JSON.stringify(list || []);
  }

  function find(list, id) {
    var hit = null;
    (list || []).forEach(function (profile) {
      if (!hit && profile.id === id) hit = profile;
    });
    return hit;
  }

  // 新档案 id:时间戳打底,撞了就加序号(不引随机数,测试可复现)
  function mintId(list) {
    var base = 'p' + Date.now().toString(36);
    var id = base;
    var n = 1;
    while (find(list, id)) {
      n += 1;
      id = base + '-' + n;
    }
    return id;
  }

  // 选中的档案不存在(被删 / 备份没带 active)时退回第一条
  function activeOf(rawActive, list) {
    if (find(list, rawActive)) return rawActive;
    return (list && list.length) ? list[0].id : '';
  }

  function hostOf(url) {
    if (typeof URL !== 'function') return '';
    try { return new URL(url).hostname; } catch (e) { return ''; }
  }

  // 下拉里显示的名字:用户起的名字最优先;没起名就用当前的模型名(换模型名字跟着变),
  // 其次域名,最后兜底文案
  function label(profile, fallback) {
    if (!profile) return fallback;
    return str(profile.name).trim() || str(profile.model) || hostOf(str(profile.url)) || fallback;
  }

  // 一条什么都没填的档案:用来避免「连点新建」在表里堆出一串未命名配置
  // 空白字符也算空——输入框那边已 trim,这里再兜一层(备份文件可能被手改成 " ")
  // 名字不算配置内容:只起了名、没填配置的档案仍算空,否则起个名就能占位,连点新建照样堆一串空壳
  function isBlank(profile) {
    if (!profile) return true;
    var blank = true;
    Object.keys(profile).forEach(function (key) {
      if (key === 'id' || key === 'name') return;
      if (str(profile[key]).trim()) blank = false;
    });
    return blank;
  }

  function upsert(list, profile) {
    var out = (list || []).filter(function (item) { return item.id !== profile.id; });
    out.push(copyProfile(profile));
    return out;
  }

  function remove(list, id) {
    return (list || []).filter(function (profile) { return profile.id !== id; });
  }

  // 抓一份档案字段(id 为键):迁移存量镜像键、保存草稿都用它
  function capture(fields, get) {
    var out = {};
    (fields || []).forEach(function (field) { out[field.id] = str(get(field.key)); });
    return out;
  }

  // 档案 -> 镜像键(key 为键):侧栏拿它写回 trans.custom.*
  function mirrorOf(fields, profile) {
    var out = {};
    (fields || []).forEach(function (field) {
      out[field.key] = profile ? str(profile[field.id]) : '';
    });
    return out;
  }

  root.CustomProfiles = {
    LIST_KEY: LIST_KEY,
    ACTIVE_KEY: ACTIVE_KEY,
    parse: parse,
    serialize: serialize,
    find: find,
    mintId: mintId,
    activeOf: activeOf,
    label: label,
    isBlank: isBlank,
    upsert: upsert,
    remove: remove,
    capture: capture,
    mirrorOf: mirrorOf
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
