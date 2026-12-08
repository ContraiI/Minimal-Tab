(function (root) {
  'use strict';

  // 支持的语言列表(含自动检测项)
  var LANGS = [
    { code: 'auto', native: '' },
    { code: 'zh-CN', native: '简体中文' },
    { code: 'zh-TW', native: '繁體中文' },
    { code: 'en', native: 'English' },
    { code: 'ja', native: '日本語' },
    { code: 'ko', native: '한국어' },
    { code: 'fr', native: 'Français' },
    { code: 'de', native: 'Deutsch' },
    { code: 'es', native: 'Español' },
    { code: 'ru', native: 'Русский' },
    { code: 'it', native: 'Italiano' },
    { code: 'pt', native: 'Português' },
    { code: 'vi', native: 'Tiếng Việt' },
    { code: 'th', native: 'ไทย' },
    { code: 'ar', native: 'العربية' },
    { code: 'hi', native: 'हिन्दी' },
    { code: 'nl', native: 'Nederlands' },
    { code: 'pl', native: 'Polski' },
    { code: 'tr', native: 'Türkçe' },
    { code: 'sv', native: 'Svenska' },
    { code: 'da', native: 'Dansk' },
    { code: 'fi', native: 'Suomi' },
    { code: 'no', native: 'Norsk' },
    { code: 'el', native: 'Ελληνικά' },
    { code: 'cs', native: 'Čeština' },
    { code: 'hu', native: 'Magyar' },
    { code: 'ro', native: 'Română' },
    { code: 'uk', native: 'Українська' },
    { code: 'id', native: 'Bahasa Indonesia' },
    { code: 'ms', native: 'Bahasa Melayu' },
    { code: 'fil', native: 'Filipino' },
    { code: 'bn', native: 'বাংলা' },
    { code: 'ur', native: 'اردو' },
    { code: 'fa', native: 'فارسی' },
    { code: 'he', native: 'עברית' },
    { code: 'ta', native: 'தமிழ்' },
    { code: 'te', native: 'తెలుగు' },
    { code: 'ml', native: 'മലയാളം' },
    { code: 'kn', native: 'ಕನ್ನಡ' },
    { code: 'mr', native: 'मराठी' },
    { code: 'pa', native: 'ਪੰਜਾਬੀ' },
    { code: 'sw', native: 'Kiswahili' }
  ];

  // 获取语言代码对应的原生名称
  function nativeName(code) {
    var entry = LANGS.find(function (l) { return l.code === code; });
    return entry ? entry.native : code;
  }



  // 当前选中引擎与引擎配置字段
  var current = { engine: 'google', fields: {} };

  // 读取某引擎配置字段的值
  function getField(eng, id) {
    var f = (eng.fields || []).find(function (x) { return x.id === id; });
    if (!f) return '';
    var v = current.fields[id];
    if (v === undefined || v === null || v === '') return f.defaultValue || '';
    return String(v);
  }


  // 必应翻译认证参数缓存(30 分钟内复用);bingAuthFetch 用于合并过期后的并发抓取
  var BING_AUTH = { host: 'www.bing.com', ig: '', token: '', key: '', iid: 'translator.5028', fetchedAt: 0 };
  var bingAuthFetch = null;

  // 抓取必应翻译页并解析认证参数
  function getBingAuth() {
    if (BING_AUTH.token && Date.now() - BING_AUTH.fetchedAt < 30 * 60 * 1000) {
      return Promise.resolve(BING_AUTH);
    }
    if (bingAuthFetch) return bingAuthFetch;
    bingAuthFetch = fetchWithTimeout('https://www.bing.com/translator').then(function (res) {
      if (!res.ok) throw httpError(res.status);
      return res.text().then(function (html) {
        var ig = (html.match(/IG:"([A-Za-z0-9]+)"/) || [])[1];
        var m = html.match(/params_AbusePreventionHelper\s*=\s*\[(\d+),"([^"]+)",\d+\]/);
        if (!ig || !m || !m[1] || !m[2]) {
          var e = new Error('BING_AUTH_PARSE');
          e.code = 'BING_AUTH_PARSE';
          throw e;
        }
        BING_AUTH.host = res.url ? new URL(res.url).host : BING_AUTH.host;
        BING_AUTH.ig = ig;
        BING_AUTH.key = m[1];
        BING_AUTH.token = m[2];
        BING_AUTH.fetchedAt = Date.now();
        return BING_AUTH;
      });
    }).then(function (auth) {
      bingAuthFetch = null;
      return auth;
    }, function (err) {
      bingAuthFetch = null;
      throw err;
    });
    return bingAuthFetch;
  }




  // 翻译请求超时(毫秒)与统一的 fetch 包装/错误结构
  var TRANSLATE_TIMEOUT_MS = 20000;

  // 带超时的 fetch:超时/网络失败均带 code,便于调用端区分
  function fetchWithTimeout(url, options, timeoutMs) {
    var controller = new AbortController();
    var opts = {};
    for (var k in (options || {})) if (k !== 'signal') opts[k] = options[k];
    opts.signal = controller.signal;
    var timer = setTimeout(function () { controller.abort(); }, timeoutMs || TRANSLATE_TIMEOUT_MS);
    var clearTimer = function () { clearTimeout(timer); };
    var wrapBody = function (res, method) {
      var body = res[method];
      if (typeof body !== 'function') return;
      var original = body.bind(res);
      return function () {
        return original.apply(null, arguments).then(function (value) {
          clearTimer();
          return value;
        }, function (err) {
          clearTimer();
          if (err && err.name === 'AbortError') {
            var te = new Error('TIMEOUT');
            te.code = 'TIMEOUT';
            te.status = 0;
            throw te;
          }
          if (err && err.code == null && err.name === 'TypeError') err.code = 'NETWORK';
          throw err;
        });
      };
    };
    return fetch(url, opts).then(function (res) {
      return {
        ok: res.ok,
        status: res.status,
        url: res.url,
        json: wrapBody(res, 'json'),
        text: wrapBody(res, 'text')
      };
    }, function (err) {
      clearTimer();
      if (err && err.name === 'AbortError') {
        var te = new Error('TIMEOUT');
        te.code = 'TIMEOUT';
        te.status = 0;
        throw te;
      }
      if (err && err.code == null) err.code = 'NETWORK';
      throw err;
    });
  }

  // 结构化 HTTP 错误:{code,status} 供上层统一映射错误文案
  function httpError(status) {
    var e = new Error('HTTP ' + status);
    e.code = 'HTTP_' + status;
    e.status = status;
    return e;
  }

  function badResponseError() {
    var e = new Error('bad response');
    e.code = 'BAD_RESPONSE';
    return e;
  }

  function parseJson(res) {
    return res.json().catch(function (err) {
      if (err && err.code) throw err;
      throw badResponseError();
    });
  }

  // 关闭思考/推理的候选档位:各家 OpenAI 兼容接口的开关参数互不相同,
  // 而严格校验的接口(如 OpenAI 官方)收到不认识的字段会直接 400。
  // 所以不能一次全发,只能按顺序试:被拒就换下一档,全部被拒则退回不带任何扩展字段的原始请求体。
  // dropTemperature:推理模型(GPT-5 / o 系列)只接受默认温度,带上 temperature 会先被 400 挡在门外,
  // 连思考开关都没机会生效,所以这两档顺带把 temperature 去掉
  var THINKING_OFF_VARIANTS = [
    { body: { thinking: { type: 'disabled' } } },                    // DeepSeek / 智谱 GLM
    { body: { enable_thinking: false } },                            // 阿里通义 / 硅基流动
    { body: { chat_template_kwargs: { enable_thinking: false } } },  // vLLM 系(Qwen 自托管/中转)
    { body: { reasoning_effort: 'none' }, dropTemperature: true },   // OpenAI GPT-5.1 / Gemini 2.5
    { body: { reasoning_effort: 'minimal' }, dropTemperature: true },// OpenAI GPT-5 / o 系列(无 none 档)
    { body: { reasoning: { effort: 'none' } } },                     // OpenRouter:彻底关闭
    { body: { reasoning: { enabled: false } } },                     // OpenRouter:旧形态
    { body: {} }                                                     // 兜底:一个扩展字段都不发
  ];

  // 档位记忆:接口地址+模型 → 上次成功的档位下标。记住后只发那一档,
  // 否则每条文本都要从第一档重新试起,白白多付几次 400。只存内存:MV3 重启后最多重探一次。
  var thinkingVariantMemo = {};

  // 400/422 才算「这个参数不被接受」,可以换档;401/403/超时/网络与档位无关,原样抛出
  function isVariantRejected(err) {
    return !!err && (err.code === 'HTTP_400' || err.code === 'HTTP_422');
  }

  // 打底请求体 + 某档位的关思考字段(打底只有模型/消息/温度,档位只追加自己的字段)
  function bodyWithVariant(base, variant) {
    var body = {};
    for (var k in base) body[k] = base[k];
    if (variant.dropTemperature) delete body.temperature;
    for (var v in variant.body) body[v] = variant.body[v];
    return body;
  }

  // 回复里是否真的带着思考内容。有些接口对不认识的字段不报错,而是默默忽略:
  // 请求虽然成功,思考却照旧开着。这种情况必须再换下一档,否则「关思考」等于没做
  function thinkingUsed(data) {
    var msg = data.choices[0].message || {};
    if (msg.reasoning_content) return true;                            // DeepSeek / 智谱 / vLLM
    if (msg.reasoning) return true;                                    // OpenRouter
    if (msg.reasoning_details && msg.reasoning_details.length) return true;
    var details = data.usage && data.usage.completion_tokens_details;   // OpenAI
    return !!(details && details.reasoning_tokens > 0);
  }

  // 发送翻译请求:被拒(400/422)就换下一档,参数被默默忽略(仍带着思考)也换下一档
  function translateWithThinkingOff(endpoint, headers, base) {
    var memoKey = endpoint + '\u0000' + base.model;
    var start = thinkingVariantMemo.hasOwnProperty(memoKey) ? thinkingVariantMemo[memoKey] : 0;
    function attempt(index) {
      return fetchWithTimeout(endpoint, {
        method: 'POST',
        headers: headers,
        body: JSON.stringify(bodyWithVariant(base, THINKING_OFF_VARIANTS[index]))
      }).then(function (res) {
        if (!res.ok) throw httpError(res.status);
        return parseJson(res);
      }).then(function (data) {
        if (!data || !data.choices || !data.choices[0] || !data.choices[0].message) throw badResponseError();
        // 只在「这一档确实把思考关掉了」时才记住它;被忽略或已是最后一档就只能认了
        if (thinkingUsed(data)) {
          if (index + 1 < THINKING_OFF_VARIANTS.length) return attempt(index + 1);
        }
        thinkingVariantMemo[memoKey] = index;
        return data.choices[0].message.content;
      }, function (err) {
        if (isVariantRejected(err) && index + 1 < THINKING_OFF_VARIANTS.length) return attempt(index + 1);
        throw err;
      });
    }
    return attempt(start);
  }

  // 各翻译引擎实现,统一 translate(text, from, to) 接口
  var ENGINES = {
    google: {
      name: 'Google',
      // 免费 Google 翻译接口(无需密钥)
      translate: function (text, from, to) {
        var url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=' +
          from + '&tl=' + to + '&dt=t&q=' + encodeURIComponent(text);
        return fetchWithTimeout(url).then(function (res) {
          if (!res.ok) throw httpError(res.status);
          return parseJson(res);
        }).then(function (data) {
          if (!Array.isArray(data) || !Array.isArray(data[0])) throw badResponseError();
          return data[0]
            .map(function (seg) { return Array.isArray(seg) ? seg[0] : ''; })
            .filter(Boolean)
            .join('');
        });
      }
    },
    microsoft: {
      name: 'Microsoft Translator',
      // 需配置订阅密钥,可选区域
      fields: [
        { id: 'key', key: 'trans.msKey', labelKey: 'transSettingsKey', type: 'password' },
        {
          id: 'region', key: 'trans.msRegion', labelKey: 'transSettingsRegion', type: 'select',
          emptyLabelKey: 'transRegionNone',
          options: [
            '', 'eastasia', 'southeastasia', 'eastus', 'eastus2', 'westus', 'westus2', 'westus3',
            'centralus', 'southcentralus', 'northcentralus', 'westcentralus', 'northeurope', 'westeurope',
            'japaneast', 'japanwest', 'koreacentral', 'koreasouth', 'australiaeast', 'australiasoutheast',
            'brazilsouth', 'southafricanorth', 'uaenorth', 'centralindia', 'southindia', 'westindia',
            'canadacentral', 'canadaeast', 'francecentral', 'germanywestcentral', 'norwayeast',
            'switzerlandnorth', 'swedencentral', 'qatarcentral', 'polandcentral', 'italynorth', 'israelcentral'
          ]
        }
      ],
      codes: { 'zh-CN': 'zh-Hans', 'zh-TW': 'zh-Hant' },
      translate: function (text, from, to) {
        var key = getField(this, 'key');
        if (!key) {
          var err = new Error('NEED_KEY');
          err.code = 'NEED_KEY';
          return Promise.reject(err);
        }
        var region = getField(this, 'region');
        var toCode = this.codes[to] || to;
        var fromCode = from === 'auto' ? '' : (this.codes[from] || from);
        var url = 'https://api.cognitive.microsofttranslator.com/translate?api-version=3.0&to=' +
          encodeURIComponent(toCode);
        if (fromCode) url += '&from=' + encodeURIComponent(fromCode);
        var headers = {
          'Ocp-Apim-Subscription-Key': key,
          'Content-Type': 'application/json',
          'Accept': 'application/json'
        };
        if (region) headers['Ocp-Apim-Subscription-Region'] = region;
        return fetchWithTimeout(url, {
          method: 'POST',
          headers: headers,
          body: JSON.stringify([{ Text: text }])
        }).then(function (res) {
          if (!res.ok) throw httpError(res.status);
          return parseJson(res);
        }).then(function (data) {
          if (!Array.isArray(data) || !data[0] || !data[0].translations || !data[0].translations[0]) {
            throw badResponseError();
          }
          return data[0].translations[0].text;
        });
      }
    },
    bing: {
      name: 'Microsoft (Unofficial)',
      nameKey: 'transEngineBing',
      // 非官方必应翻译,自动抓取认证参数,令牌过期时重试一次
      codes: { 'zh-CN': 'zh-Hans', 'zh-TW': 'zh-Hant' },
      translate: function (text, from, to) {
        var self = this;
        var doRequest = function () {
          return getBingAuth().then(function (auth) {
            var toCode = self.codes[to] || to;
            var fromCode = from === 'auto' ? 'auto-detect' : (self.codes[from] || from);
            var url = 'https://' + auth.host + '/ttranslatev3?isVertical=1&&IG=' + encodeURIComponent(auth.ig) +
              '&IID=' + encodeURIComponent(auth.iid) + '&token=' + encodeURIComponent(auth.token) +
              '&key=' + encodeURIComponent(auth.key);
            var body = 'fromLang=' + encodeURIComponent(fromCode) +
              '&text=' + encodeURIComponent(text) +
              '&to=' + encodeURIComponent(toCode);
            return fetchWithTimeout(url, {
              method: 'POST',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
              body: body
            }).then(function (res) {
              if (res.status === 205 || res.status === 401 || res.status === 403) {
                var e = new Error('BING_AUTH_STALE');
                e.code = 'BING_AUTH_STALE';
                throw e;
              }
              if (!res.ok) throw httpError(res.status);
              return parseJson(res);
            }).then(function (data) {
              if (!Array.isArray(data) || !data[0] || !data[0].translations || !data[0].translations[0]) {
                throw badResponseError();
              }
              return data[0].translations[0].text;
            });
          });
        };
        return doRequest().catch(function (err) {

          if (err && err.code === 'BING_AUTH_STALE') {
            BING_AUTH.fetchedAt = 0;
            return doRequest();
          }
          throw err;
        });
      }
    },
    custom: {
      name: 'Custom (OpenAI compatible)',
      nameKey: 'transEngineCustom',
      // 兼容 OpenAI 接口的自定义引擎,需 URL/密钥/模型
      fields: [
        { id: 'url', key: 'trans.custom.url', labelKey: 'transCustomUrl', type: 'text', placeholderKey: 'transCustomUrlPlaceholder' },
        { id: 'key', key: 'trans.custom.key', labelKey: 'transSettingsKey', type: 'password' },
        { id: 'model', key: 'trans.custom.model', labelKey: 'transCustomModel', type: 'text', placeholderKey: 'transCustomModelPlaceholder', fetchModels: true },
        { id: 'prompt', key: 'trans.custom.prompt', labelKey: 'transCustomPrompt', type: 'text', wideLabel: true }
      ],
      translate: function (text, from, to) {
        var url = getField(this, 'url');
        var key = getField(this, 'key');
        var model = getField(this, 'model');
        if (!url || !key || !model) {
          var err = new Error('MISSING_CONFIG');
          err.code = 'MISSING_CONFIG';
          return Promise.reject(err);
        }
        var srcName = from === 'auto' ? '' : nativeName(from);
        var tgtName = nativeName(to);
        var customPrompt = getField(this, 'prompt');
        var systemPrompt = customPrompt
          ? customPrompt.replace(/\{source\}/g, srcName || 'auto').replace(/\{target\}/g, tgtName)
          : 'You are a professional translation engine. ' +
            (srcName
              ? 'Translate the text from ' + srcName + ' to ' + tgtName + '.'
              : 'Detect the source language and translate the text into ' + tgtName + '.') +
            ' Output only the translated text, without quotes or explanations.';
        var headers = { 'Content-Type': 'application/json' };
        if (key) headers['Authorization'] = 'Bearer ' + key;
        var base = {
          model: model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: text }
          ],
          temperature: 0.3
        };
        var endpoint = url.replace(/\/+$/, '') + '/chat/completions';
        return translateWithThinkingOff(endpoint, headers, base);
      }
    }
  };


  // 切换当前引擎并更新其配置字段
  function setSettings(engineId, fieldsById) {
    current.engine = ENGINES[engineId] ? engineId : 'google';
    current.fields = fieldsById || {};
  }

  // 使用当前引擎翻译文本
  function translateText(text, from, to) {
    return ENGINES[current.engine].translate(text, from, to);
  }

  // 对外暴露引擎模块接口(供 service worker / 页面脚本使用)
  root.TranslateEngine = {
    LANGS: LANGS,
    ENGINES: ENGINES,
    setSettings: setSettings,
    translateText: translateText
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
