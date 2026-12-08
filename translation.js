(function () {
  'use strict';


  // 颜色工具统一走 color-utils.js(共享模块;此处原为「移植自标签页 script.js」的第二份拷贝),
  // 只留同名别名,取色器内部与其余调用点都不用改
  var hexToRgb = ColorUtils.hexToRgb;
  var hsvToRgb = ColorUtils.hsvToRgb;
  var rgbToHsv = ColorUtils.rgbToHsv;

  // 应用主题色到 CSS 变量,并根据亮度选择对比文字色
  // 实现与默认值(含非法值回落 #2563eb)都在 color-utils.js,与 newtab、扩展弹窗同一份
  function applyAccent(hex) {
    ColorUtils.applyAccentVars(hex);
  }

  // 系统深浅色与「系统主题切换」订阅统一走 dom-utils.js(共享模块):整个页面只建一次 MediaQueryList
  // (原先这里每次调用 getSystemDark() 都新建一个,订阅处又另建一个)
  var getSystemDark = DomUtils.getSystemDark;

  // 应用主题模式(系统/浅色/深色)
  function applyThemeMode() {
    var mode = localStorage.getItem('themeMode') || 'system';
    var isDark = mode === 'system' ? getSystemDark() : mode === 'dark';
    document.body.classList.toggle('light-mode', !isDark);
  }

  applyAccent(localStorage.getItem('accentColor'));
  applyThemeMode();

  DomUtils.onSystemThemeChange(function () {
    if ((localStorage.getItem('themeMode') || 'system') === 'system') applyThemeMode();
  });


  // 同步其他标签页对主题/语言的修改
  window.addEventListener('storage', function (e) {
    if (e.key === 'accentColor') applyAccent(e.newValue);
    if (e.key === 'themeMode') applyThemeMode();
    if (e.key === 'language') {
      setLanguage(e.newValue || 'zh-CN');
      renderLangUI();
    }
    if (e.key === 'ui.trans.locked.' + ENGINE && engineFieldsEl && sidebarStore) {
      renderEngineSection(engineFieldsEl, sidebarStore);
    }
  });

  // 新标签页「恢复默认设置」发出重置标记时,整页重建为默认
  chrome.storage.onChanged.addListener(function (changes, area) {
    var c = changes['__mtSettingsReset'];
    if (area === 'local' && c && c.newValue != null) {
      window.location.reload();
    }
  });



  var LANGS = TranslateEngine.LANGS;

  // 语言代码转 i18n key(如 zh-CN → langZhCn)
  function langKeyOf(code) {
    return 'lang' + code.split('-').map(function (part) {
      return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
    }).join('');
  }

  // 语言选项的显示文本(本地化名 + 原生名)
  function labelOf(code) {
    var entry = LANGS.find(function (l) { return l.code === code; });
    if (!entry) return code;
    if (code === 'auto') return t('transDetect');
    return t(langKeyOf(code)) + '(' + entry.native + ')';
  }


  // 翻译设置与当前语言状态
  var LS = {
    source: 'trans.sourceLang',
    target: 'trans.targetLang',
    engine: 'trans.engine'
  };
  var ENGINE = localStorage.getItem(LS.engine) || 'google';
  var sourceLang = localStorage.getItem(LS.source) || 'auto';
  var targetLang = localStorage.getItem(LS.target) || 'zh-CN';
  var lastRealSource = sourceLang !== 'auto' ? sourceLang : null;
  var DEBOUNCE_MS = 600;

  // 依据引擎错误 code/status 返回更具体的 i18n key;无法归类返回 null
  function translateErrorKey(code, status) {
    if (code === 'TIMEOUT') return 'transErrTimeout';
    if (code === 'NETWORK') return 'transErrNetwork';
    if (code === 'BAD_RESPONSE') return 'transErrBadResponse';
    var s = String(code || '');
    if (status === 429 || s === 'HTTP_429' ||
        /RequestLimitExceeded|LimitExceeded|TooManyRequests|RateLimit|QPS/i.test(s)) return 'transErrBusy';
    // 认证类失败不再单列:唯一会产出 AuthFailure/SignatureFailure 这类专有码的腾讯云 TMT 已于 v1.4.2 移除,
    // 现存引擎的 401/403 一律由下面按 HTTP 状态归类(与删除该分支前的实际行为一致)
    if (/^HTTP_5\d\d$/.test(s)) return 'transErrServer';
    if (/^HTTP_4\d\d$/.test(s)) return 'transErrRejected';
    if (status >= 500) return 'transErrServer';
    return null;
  }

  // 保存源/目标语言并同步到 chrome.storage
  function saveSettings() {
    localStorage.setItem(LS.source, sourceLang);
    localStorage.setItem(LS.target, targetLang);
    syncTransToStorage();
  }


  // 把全部 trans.* 设置同步给后台(供整页翻译使用)
  function syncTransToStorage() {
    var obj = {};
    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (k && k.indexOf('trans.') === 0) obj[k] = localStorage.getItem(k);
    }
    chrome.storage.local.set(obj);
  }

  var srcDropdown = null;
  var tgtDropdown = null;
  var pageDropdowns = [];
  var engineFieldDropdowns = [];
  var engineFieldsEl = null;
  var sidebarStore = null;

  function renderLangUI() {
    if (srcDropdown) srcDropdown.updateTrigger();
    if (tgtDropdown) tgtDropdown.updateTrigger();
    pageDropdowns.forEach(function (d) { d.updateTrigger(); });
    engineFieldDropdowns.forEach(function (d) { d.updateTrigger(); });
  }

  // 引擎显示名(优先 i18n key)
  function engineName(eng) {
    return eng.nameKey ? t(eng.nameKey) : eng.name;
  }



  var ENGINES = TranslateEngine.ENGINES;

  function storedEngineField(f) {
    var value = localStorage.getItem(f.key);
    return value || f.defaultValue || '';
  }

  // 把侧边栏的引擎配置同步给 TranslateEngine
  function syncSidebarEngine() {
    var eng = ENGINES[ENGINE] || ENGINES.google;
    var fields = {};
    (eng.fields || []).forEach(function (f) { fields[f.id] = storedEngineField(f); });
    TranslateEngine.setSettings(ENGINE, fields);
  }


  if (!ENGINES[ENGINE]) ENGINE = 'google';


  document.addEventListener('DOMContentLoaded', function () {
    // 翻译输入/输出与结果状态 DOM
    var inputEl = document.getElementById('transInput');
    var resultText = document.getElementById('resultText');
    var resultStatus = document.getElementById('resultStatus');
    var clearBtn = document.getElementById('clearBtn');
    var swapBtn = document.getElementById('swapBtn');

    var debounceTimer = null;
    var seq = 0;

    // 显示翻译状态/错误信息
    function setStatus(text, isError) {
      resultStatus.textContent = text || '';
      resultStatus.classList.toggle('hidden', !text);
      resultStatus.classList.toggle('error', !!isError);
    }

    // 清空结果并取消进行中的翻译
    function clearResult() {
      seq++;
      clearTimeout(debounceTimer);
      resultText.textContent = '';
      setStatus('');
    }

    function renderResult(text) {
      resultText.textContent = text;
      setStatus('');
    }

    // 执行翻译,通过序号丢弃过期结果
    function doTranslate(text) {
      var id = ++seq;
      setStatus(t('transTranslating'));
      syncSidebarEngine();
      TranslateEngine.translateText(text, sourceLang, targetLang).then(function (out) {
        if (id !== seq) return;
        renderResult(out);
      }).catch(function (err) {
        if (id !== seq) return;
        var code = err && err.code;
        if (code === 'NEED_KEY' || code === 'MISSING_CONFIG') {
          setStatus(code === 'NEED_KEY' ? t('transNeedKey') : t('transNeedConfig'), true);
          return;
        }
        setStatus(t(translateErrorKey(code, err && err.status) || 'transError'), true);
        console.error('翻译失败', err);
      });
    }

    // 输入防抖后触发翻译
    function scheduleTranslate() {
      clearTimeout(debounceTimer);
      var text = inputEl.value.trim();
      if (!text) { clearResult(); return; }
      debounceTimer = setTimeout(function () { doTranslate(text); }, DEBOUNCE_MS);
    }

    function retranslate() { scheduleTranslate(); }


    // 下拉选择框工厂:渲染选项、更新触发器文案、点击关闭
    function buildDropdown(wrapEl, listEl, options, labelFn, getActive, onChange) {
      function render() {
        listEl.innerHTML = '';
        options.forEach(function (code) {
          var item = document.createElement('div');
          item.className = 'lang-option' + (code === getActive() ? ' active' : '');
          item.textContent = labelFn(code);
          item.dataset.code = code;
          item.addEventListener('click', function () {
            onChange(code);
            updateTrigger();
            wrapEl.classList.remove('open');
          });
          listEl.appendChild(item);
        });
      }
      function updateTrigger() {
        wrapEl.querySelector('.lang-trigger-label').textContent = labelFn(getActive());
      }
      wrapEl.querySelector('.lang-trigger').addEventListener('click', function (e) {
        e.stopPropagation();
        document.querySelectorAll('.lang-select.open').forEach(function (w) {
          if (w !== wrapEl) w.classList.remove('open');
        });
        wrapEl.classList.toggle('open');
        render();
      });
      return { render: render, updateTrigger: updateTrigger };
    }

    var sourceOptions = LANGS.map(function (l) { return l.code; });
    var targetOptions = LANGS.filter(function (l) { return l.code !== 'auto'; }).map(function (l) { return l.code; });

    srcDropdown = buildDropdown(
      document.getElementById('sourceLangSelect'),
      document.getElementById('sourceLangList'),
      sourceOptions,
      labelOf,
      function () { return sourceLang; },
      function (code) {
        sourceLang = code;
        if (code !== 'auto') lastRealSource = code;
        saveSettings();
        retranslate();
      }
    );

    tgtDropdown = buildDropdown(
      document.getElementById('targetLangSelect'),
      document.getElementById('targetLangList'),
      targetOptions,
      labelOf,
      function () { return targetLang; },
      function (code) {
        targetLang = code;
        saveSettings();
        retranslate();
        renderStylePreviews();
      }
    );


    // 交换源/目标语言(自动检测时取上次真实源语言)
    swapBtn.addEventListener('click', function () {
      if (sourceLang === 'auto') {
        var oldTarget = targetLang;
        sourceLang = oldTarget;
        targetLang = (lastRealSource && lastRealSource !== oldTarget)
          ? lastRealSource
          : (oldTarget === 'en' ? 'zh-CN' : 'en');
      } else {
        var s = sourceLang;
        sourceLang = targetLang;
        targetLang = s;
      }
      lastRealSource = sourceLang !== 'auto' ? sourceLang : lastRealSource;
      saveSettings();
      renderLangUI();
      retranslate();
    });


    var justFocused = false;

    // 聚焦时全选文本(先聚焦不选中,避免破坏选择)
    inputEl.addEventListener('focus', function () {
      inputEl.select();
      justFocused = true;
    });


    inputEl.addEventListener('mouseup', function (e) {
      if (justFocused) {
        e.preventDefault();
        justFocused = false;
      }
    });

    inputEl.addEventListener('blur', function () {
      justFocused = false;
    });

    // 输入时防抖翻译,并按内容显示/隐藏清空按钮
    inputEl.addEventListener('input', function () {
      scheduleTranslate();
      clearBtn.style.display = inputEl.value ? 'flex' : 'none';
    });

    clearBtn.addEventListener('click', function () {
      inputEl.value = '';
      inputEl.focus();
      clearResult();
      clearBtn.style.display = 'none';
    });


    var settingsBtn = document.getElementById('settingsBtn');
    var settingsOverlay = document.getElementById('settingsOverlay');
    var settingsCloseBtn = document.getElementById('settingsCloseBtn');

    // 关闭设置面板:收起浮层,并让译文样式回到折叠、样式子菜单回到默认折叠、打开的色盘关闭
    // (styleSection/取色器在下文声明,var 提升 + 空值判断,调用时必已赋值)
    function closeSettingsPanel() {
      settingsOverlay.classList.remove('open');
      if (styleSection) styleSection.classList.add('collapsed');
      styleSubgroups.forEach(function (id) {
        var sec = document.getElementById(id);
        if (sec) {
          sec.classList.add('collapsed');
          var body = sec.querySelector('.style-group-body');
          if (body) body.inert = true;
        }
      });
      if (engineFieldsEl && sidebarStore) renderEngineSection(engineFieldsEl, sidebarStore);
      if (pageTransFontPicker && pageTransFontPicker.isOpen()) pageTransFontPicker.close();
      if (pageTransLinePicker && pageTransLinePicker.isOpen()) pageTransLinePicker.close();
    }

    // 设置弹窗的打开/关闭(带淡入淡出)
    if (settingsBtn && settingsOverlay) {
      settingsBtn.addEventListener('click', function () {
        settingsOverlay.classList.add('open');
      });
      settingsCloseBtn.addEventListener('click', closeSettingsPanel);
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') closeSettingsPanel();
      });
    }



    // ===== 自定义 (OpenAI 兼容) 引擎的多套配置 =====
    // 档案表与选择键的口径在 custom-profiles.js 里;引擎真正读取的仍是 trans.custom.* 这组
    // 镜像键,所以「换一家」= 把选中档案投影到镜像键 —— translate-engine.js 与 background.js
    // 不用认识档案,网页翻译链路零改动。
    var CUSTOM_ENGINE_ID = 'custom';
    var CUSTOM_PROFILE_NEW = '__new__';
    // 档案自己的名字:不进 trans.custom.* 镜像键(引擎不认识它),只跟着档案表存取
    var CUSTOM_PROFILE_NAME = 'name';

    function customEngineFields() {
      var eng = TranslateEngine.ENGINES[CUSTOM_ENGINE_ID];
      return (eng && eng.fields) || [];
    }

    function loadCustomProfiles() {
      return CustomProfiles.parse(localStorage.getItem(CustomProfiles.LIST_KEY));
    }

    // 把档案变成「当前配置」:选择键与镜像键一起落盘,三者永远同指一条档案
    function setCustomProfileActive(list, profile) {
      localStorage.setItem(CustomProfiles.LIST_KEY, CustomProfiles.serialize(list));
      localStorage.setItem(CustomProfiles.ACTIVE_KEY, profile.id);
      var mirror = CustomProfiles.mirrorOf(customEngineFields(), profile);
      Object.keys(mirror).forEach(function (key) { localStorage.setItem(key, mirror[key]); });
    }

    // 至少得有一条档案:老用户升级时用镜像键(trans.custom.*)里的存量配置种子第一条,
    // 所以「原本就填好的一家」升级后依然是当前配置,不需要重新填一遍
    function ensureCustomProfiles() {
      var list = loadCustomProfiles();
      var storedActive = localStorage.getItem(CustomProfiles.ACTIVE_KEY);
      var activeId = CustomProfiles.activeOf(storedActive, list);
      if (!list.length) {
        var seed = CustomProfiles.capture(customEngineFields(), function (key) {
          return localStorage.getItem(key) || '';
        });
        seed.id = CustomProfiles.mintId([]);
        list = CustomProfiles.upsert([], seed);
        setCustomProfileActive(list, seed);
        activeId = seed.id;
      } else if (storedActive !== activeId) {
        localStorage.setItem(CustomProfiles.ACTIVE_KEY, activeId);
      }
      return { list: list, activeId: activeId, profile: CustomProfiles.find(list, activeId) };
    }

    // 换定一家:落盘 + 解除锁定 + 通知引擎 + 重画。切换/新建/删除共用这一条路径,
    // 「当前档案 = 选择键 = 镜像键」的三方一致只在这里维护
    function activateCustomProfile(list, profile, containerEl, store) {
      setCustomProfileActive(list, profile);
      // 锁定是「这一家的配置确认过了」,换到别的家不成立
      localStorage.removeItem('ui.trans.locked.' + CUSTOM_ENGINE_ID);
      store.onFieldChange();
      renderEngineSection(containerEl, store);
    }

    // 下拉换档 / 新建:只动选择键与镜像键,引擎侧无感
    function selectCustomProfile(id, containerEl, store) {
      var state = ensureCustomProfiles();
      var list = state.list;
      var profile = CustomProfiles.find(list, id);
      if (!profile) {
        // 新建:当前这一家还全空就直接用它,免得连点几下在下拉里堆一串「未命名配置」
        if (!CustomProfiles.isBlank(state.profile)) {
          profile = CustomProfiles.capture(customEngineFields(), function () { return ''; });
          profile.id = CustomProfiles.mintId(list);
          list = CustomProfiles.upsert(list, profile);
        } else {
          profile = state.profile;
        }
      }
      activateCustomProfile(list, profile, containerEl, store);
    }

    // 「确定」时把草稿一并写回当前档案(镜像键由 buildEngineFooter 原有的 store.set 写入)
    function commitCustomProfile(values) {
      var state = ensureCustomProfiles();
      var profile = { id: state.activeId, name: values[CUSTOM_PROFILE_NAME] || '' };
      customEngineFields().forEach(function (f) { profile[f.id] = values[f.id] || ''; });
      setCustomProfileActive(CustomProfiles.upsert(state.list, profile), profile);
    }

    // 删掉当前档案并切到剩下的一条;只剩一条时不给删,免得进入「没有任何配置」的死角
    function deleteCustomProfile(containerEl, store) {
      var state = ensureCustomProfiles();
      if (state.list.length < 2) return;
      if (typeof window.confirm === 'function' && !window.confirm(t('transCustomProfileDeleteConfirm'))) return;
      var list = CustomProfiles.remove(state.list, state.activeId);
      activateCustomProfile(list, CustomProfiles.find(list, CustomProfiles.activeOf('', list)), containerEl, store);
    }

    // 配置选择行:自定义引擎区顶部的一行下拉,末项永远是「新建配置」
    function buildProfileRow(state, containerEl, store) {
      var row = document.createElement('div');
      row.className = 'setting-row';
      var label = document.createElement('label');
      label.className = 'setting-label';
      label.dataset.i18n = 'transCustomProfile';
      label.textContent = t('transCustomProfile');
      row.appendChild(label);

      var wrap = document.createElement('div');
      wrap.className = 'lang-select';
      var trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.className = 'lang-trigger';
      trigger.innerHTML = '<span class="lang-trigger-label"></span>';
      var listEl = document.createElement('div');
      listEl.className = 'lang-list';
      wrap.appendChild(trigger);
      wrap.appendChild(listEl);
      var options = state.list.map(function (p) { return p.id; });
      options.push(CUSTOM_PROFILE_NEW);
      var dropdown = buildDropdown(
        wrap, listEl, options,
        function (id) {
          if (id === CUSTOM_PROFILE_NEW) return t('transCustomProfileNew');
          return CustomProfiles.label(CustomProfiles.find(state.list, id), t('transCustomProfileUntitled'));
        },
        function () { return state.activeId; },
        function (id) { selectCustomProfile(id, containerEl, store); }
      );
      dropdown.updateTrigger();
      engineFieldDropdowns.push(dropdown);
      row.appendChild(wrap);
      return row;
    }

    // 配置名行:给这一家起个名字,下拉里就显示它;留空则回落到模型名
    function buildNameRow(editStore, containerEl, locked) {
      var row = document.createElement('div');
      row.className = 'setting-row';
      var label = document.createElement('label');
      label.className = 'setting-label';
      label.dataset.i18n = 'transCustomProfileName';
      label.textContent = t('transCustomProfileName');
      row.appendChild(label);
      var input = buildFieldInput({
        id: CUSTOM_PROFILE_NAME,
        type: 'text',
        placeholderKey: 'transCustomProfileNamePlaceholder'
      }, CUSTOM_PROFILE_NAME, editStore);
      if (locked) input.disabled = true;
      row.appendChild(input);
      containerEl.appendChild(row);
    }

    // 渲染当前引擎的配置字段(文本框/下拉/模型拉取按钮);已确认的引擎锁定为只读
    function renderEngineSection(containerEl, store) {
      containerEl.innerHTML = '';
      var engId = store.engine();
      var eng = TranslateEngine.ENGINES[engId] || TranslateEngine.ENGINES.google;
      var fields = eng.fields || [];
      var locked = localStorage.getItem('ui.trans.locked.' + engId) === '1';
      // 自定义引擎的各字段是「当前档案」的内容(镜像键只是它的投影),其余引擎仍直读 localStorage
      var customProfiles = engId === CUSTOM_ENGINE_ID ? ensureCustomProfiles() : null;
      var draft = {};
      fields.forEach(function (f) {
        draft[f.id] = customProfiles ? (customProfiles.profile[f.id] || '') : storedEngineField(f);
      });
      draft[CUSTOM_PROFILE_NAME] = customProfiles ? (customProfiles.profile[CUSTOM_PROFILE_NAME] || '') : '';
      var editStore = {
        get: function (fullKey) {
          if (fullKey === CUSTOM_PROFILE_NAME) return draft[CUSTOM_PROFILE_NAME];
          var field = fields.find(function (f) { return f.key === fullKey; });
          return field ? draft[field.id] : '';
        },
        set: function (fullKey, value) {
          if (fullKey === CUSTOM_PROFILE_NAME) { draft[CUSTOM_PROFILE_NAME] = value; return; }
          var field = fields.find(function (f) { return f.key === fullKey; });
          if (field) draft[field.id] = value;
        },
        engine: store.engine
      };
      engineFieldDropdowns = [];

      if (customProfiles) {
        containerEl.appendChild(buildProfileRow(customProfiles, containerEl, store));
        buildNameRow(editStore, containerEl, locked);
      }

      fields.forEach(function (f) {
        var fullKey = f.key;
        var row = document.createElement('div');
        row.className = 'setting-row' + (f.wideLabel ? ' setting-row-stacked' : '');
        var label = document.createElement('label');
        label.className = 'setting-label';
        label.dataset.i18n = f.labelKey;
        label.textContent = t(f.labelKey);
        row.appendChild(label);

        if (f.type === 'select') {

          var selWrap = document.createElement('div');
          selWrap.className = 'lang-select';
          var trigger = document.createElement('button');
          trigger.type = 'button';
          trigger.className = 'lang-trigger';
          trigger.innerHTML = '<span class="lang-trigger-label"></span>';
          var listEl = document.createElement('div');
          listEl.className = 'lang-list';
          selWrap.appendChild(trigger);
          selWrap.appendChild(listEl);
          var fieldDropdown = buildDropdown(
            selWrap, listEl, f.options,
            function (v) { return v === '' ? t(f.emptyLabelKey || '') : v; },
            function () { return editStore.get(fullKey); },
            function (v) { editStore.set(fullKey, v); }
          );
          fieldDropdown.updateTrigger();
          engineFieldDropdowns.push(fieldDropdown);
          if (locked) { trigger.disabled = true; trigger.classList.add('locked'); }
          row.appendChild(selWrap);
        } else if (f.fetchModels) {
          var wrap = document.createElement('div');
          wrap.className = 'setting-model-wrap';
          var input = buildFieldInput(f, fullKey, editStore);
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'setting-fetch-btn';
          btn.title = t('transFetchModels');
          btn.dataset.i18nTitle = 'transFetchModels';
          btn.innerHTML = '<svg viewBox="0 0 24 24"><path d="M17.65 6.35A7.95 7.95 0 0 0 12 4a8 8 0 1 0 7.73 10h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z"/></svg>';
          var listEl = document.createElement('div');
          listEl.className = 'model-list';
          if (locked) { input.disabled = true; btn.disabled = true; }
          btn.addEventListener('click', function (e) {
            e.stopPropagation();
            fetchModels(editStore, listEl, f, input);
          });
          wrap.appendChild(input);
          wrap.appendChild(btn);
          wrap.appendChild(listEl);
          row.appendChild(wrap);
        } else {
          var fieldInput = buildFieldInput(f, fullKey, editStore);
          if (locked) fieldInput.disabled = true;
          row.appendChild(fieldInput);
        }
        containerEl.appendChild(row);
      });

      if (fields.length) {
        containerEl.appendChild(buildEngineFooter(engId, containerEl, store, editStore, locked));
      }
    }

    // 构建单个配置输入框
    function buildFieldInput(f, fullKey, store) {
      var input = document.createElement('input');
      input.className = 'setting-input';
      input.type = f.type || 'text';
      input.autocomplete = 'off';
      input.spellcheck = false;
      input.dataset.field = f.id;
      if (f.placeholderKey) {
        input.dataset.i18nPlaceholder = f.placeholderKey;
        input.placeholder = t(f.placeholderKey);
      }
      input.value = store.get(fullKey);
      input.addEventListener('input', function () {
        store.set(fullKey, input.value.trim());
      });
      return input;
    }

    // 收集当前引擎各字段的草稿值
    function collectEngineValues(eng, store) {
      var values = {};
      (eng.fields || []).forEach(function (f) { values[f.id] = store.get(f.key); });
      return values;
    }

    // 引擎配置底部:测试(检测可用性) + 确定/修改(保存并锁定 / 解锁)
    function buildEngineFooter(engId, containerEl, store, editStore, locked) {
      var eng = TranslateEngine.ENGINES[engId] || TranslateEngine.ENGINES.google;
      var testSeq = 0;
      var footer = document.createElement('div');
      footer.className = 'engine-footer';
      var status = document.createElement('div');
      status.className = 'engine-test-status';
      function renderTestStatus(key, vars, state) {
        status.dataset.i18n = key || '';
        status.dataset.i18nVars = vars ? JSON.stringify(vars) : '';
        status.textContent = key ? t(key, vars) : '';
        status.classList.remove('ok', 'error');
        if (state) status.classList.add(state);
      }
      var actions = document.createElement('div');
      actions.className = 'engine-footer-actions';

      var testBtn = document.createElement('button');
      testBtn.type = 'button';
      testBtn.className = 'engine-test-btn';
      testBtn.dataset.i18n = 'transTest';
      testBtn.textContent = t('transTest');
      testBtn.addEventListener('click', function () {
        var id = ++testSeq;
        var startedAt = (window.performance && typeof window.performance.now === 'function')
          ? window.performance.now()
          : Date.now();
        testBtn.disabled = true;
        saveBtn.disabled = true;
        renderTestStatus('transTesting');
        TranslateEngine.setSettings(engId, collectEngineValues(eng, editStore));
        var testRequest = TranslateEngine.translateText('Hello', 'en', 'zh-CN');
        syncSidebarEngine();
        testRequest.then(function () {
          if (id !== testSeq) return;
          var endedAt = (window.performance && typeof window.performance.now === 'function')
            ? window.performance.now()
            : Date.now();
          renderTestStatus('transTestSuccess', {
            latency: Math.max(0, Math.round(endedAt - startedAt))
          }, 'ok');
        }).catch(function (err) {
          if (id !== testSeq) return;
          var code = err && err.code;
          var detail = translateErrorKey(code, err && err.status);
          var key = code === 'NEED_KEY'
            ? 'transTestFailedKey'
            : (code === 'MISSING_CONFIG' ? 'transTestFailedConfig' : (detail || 'transTestFailed'));
          renderTestStatus(key, null, 'error');
        }).then(function () {
          if (id !== testSeq) return;
          testBtn.disabled = false;
          saveBtn.disabled = false;
        });
      });

      var saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'engine-save-btn';
      saveBtn.dataset.i18n = locked ? 'transModify' : 'transConfirm';
      saveBtn.textContent = t(locked ? 'transModify' : 'transConfirm');
      saveBtn.addEventListener('click', function () {
        if (locked) {
          localStorage.removeItem('ui.trans.locked.' + engId);
        } else {
          var values = collectEngineValues(eng, editStore);
          (eng.fields || []).forEach(function (f) {
            store.set(f.key, values[f.id]);
          });
          // 自定义引擎的「确定」= 保存这一家:草稿连同名字一起写进当前档案,换回来时还在
          if (engId === CUSTOM_ENGINE_ID) {
            values[CUSTOM_PROFILE_NAME] = editStore.get(CUSTOM_PROFILE_NAME);
            commitCustomProfile(values);
          }
          localStorage.setItem('ui.trans.locked.' + engId, '1');
          store.onFieldChange && store.onFieldChange();
        }
        renderEngineSection(containerEl, store);
      });

      actions.appendChild(testBtn);
      actions.appendChild(saveBtn);
      // 只剩一条配置时不给删:至少留一家,否则界面会退化成"空白且无处可填"
      if (engId === CUSTOM_ENGINE_ID && ensureCustomProfiles().list.length > 1) {
        var deleteBtn = document.createElement('button');
        deleteBtn.type = 'button';
        deleteBtn.className = 'engine-delete-btn';
        deleteBtn.dataset.i18n = 'transCustomProfileDelete';
        deleteBtn.textContent = t('transCustomProfileDelete');
        deleteBtn.addEventListener('click', function () {
          deleteCustomProfile(containerEl, store);
        });
        actions.appendChild(deleteBtn);
      }
      footer.appendChild(status);
      footer.appendChild(actions);
      return footer;
    }

    // 模型列表区域的提示信息
    function renderModelHint(listEl, msg) {
      listEl.innerHTML = '';
      var div = document.createElement('div');
      div.className = 'model-hint';
      div.textContent = msg;
      listEl.appendChild(div);
      listEl.classList.add('open');
    }

    // 渲染可选择的模型列表
    function renderModelList(listEl, ids, f, input, store) {
      listEl.innerHTML = '';
      var fullKey = f.key;
      ids.forEach(function (id) {
        var item = document.createElement('div');
        item.className = 'model-option' + (id === input.value ? ' active' : '');
        item.textContent = id;
        item.addEventListener('click', function () {
          input.value = id;
          store.set(fullKey, id);
          listEl.classList.remove('open');
        });
        listEl.appendChild(item);
      });
      listEl.classList.add('open');
    }



    // 从各种响应结构里提取模型 ID 并去重
    function extractModelIds(data) {
      var ids = [];
      var push = function (v) {
        if (typeof v === 'string' && v) { ids.push(v); }
        else if (v && typeof v === 'object') {
          var id = v.id || v.model || v.name || v.model_id || v.slug;
          if (typeof id === 'string' && id) ids.push(id);
        }
      };
      var arr = null;
      if (Array.isArray(data)) arr = data;
      else if (data && Array.isArray(data.data)) arr = data.data;
      else if (data && Array.isArray(data.models)) arr = data.models;
      else if (data && data.data && Array.isArray(data.data.data)) arr = data.data.data;
      if (arr) arr.forEach(push);
      return ids.filter(function (v, i) { return ids.indexOf(v) === i; });
    }

    // 读取自定义引擎的某配置字段
    function engineStoreField(store, id) {
      var eng = TranslateEngine.ENGINES.custom;
      var fd = (eng.fields || []).find(function (x) { return x.id === id; });
      if (!fd) return '';
      return store.get(fd.key);
    }


    // 调用自定义引擎的 /models 接口拉取可用模型
    function fetchModels(store, listEl, f, input) {
      var url = engineStoreField(store, 'url');
      var key = engineStoreField(store, 'key');
      if (!url || !key) {
        renderModelHint(listEl, t('transModelNeedUrlKey'));
        return;
      }
      renderModelHint(listEl, t('transModelLoading'));
      fetch(url.replace(/\/+$/, '') + '/models', {
        headers: { 'Authorization': 'Bearer ' + key }
      }).then(function (res) {
        if (res.status === 401 || res.status === 403) {
          var e = new Error('AUTH');
          e.code = 'AUTH';
          throw e;
        }
        if (!res.ok) {
          var e2 = new Error('NOT_SUPPORTED');
          e2.code = 'NOT_SUPPORTED';
          e2.status = res.status;
          throw e2;
        }

        var ctype = (res.headers && res.headers.get && res.headers.get('Content-Type')) || '';
        if (ctype && ctype.indexOf('json') === -1) {
          var e3 = new Error('NOT_SUPPORTED');
          e3.code = 'NOT_SUPPORTED';
          e3.status = res.status;
          throw e3;
        }
        return res.json();
      }).then(function (data) {
        var ids = extractModelIds(data);
        if (!ids.length) {
          var e4 = new Error('NO_MODELS');
          e4.code = 'NO_MODELS';
          throw e4;
        }
        renderModelList(listEl, ids, f, input, store);
      }).catch(function (err) {
        var code = err && err.code;
        if (code === 'AUTH') {
          renderModelHint(listEl, t('transModelAuthFailed'));
          return;
        }
        if (code === 'NOT_SUPPORTED' || code === 'NO_MODELS' || err instanceof SyntaxError) {
          var msg = t('transModelNotSupported');
          if (err && err.status) msg += ' (HTTP ' + err.status + ')';
          renderModelHint(listEl, msg);
          return;
        }
        renderModelHint(listEl, t('transModelFetchFailed'));
      });
    }


    engineFieldsEl = document.getElementById('engineFields');
    // 引擎配置的读写封装(读写 localStorage 并同步给引擎)
    sidebarStore = {
      get: function (fullKey) { return localStorage.getItem(fullKey) || ''; },
      set: function (fullKey, val) { localStorage.setItem(fullKey, val); },
      engine: function () { return ENGINE; },
      setEngine: function (id) { ENGINE = id; localStorage.setItem(LS.engine, id); },
      onEngineChange: function () {
        syncSidebarEngine();
        renderEngineSection(engineFieldsEl, sidebarStore);
        retranslate();
        syncTransToStorage();
      },
      onFieldChange: function () { syncSidebarEngine(); syncTransToStorage(); }
    };

    var engineDropdown = buildDropdown(
      document.getElementById('engineSelect'),
      document.getElementById('engineList'),
      Object.keys(ENGINES),
      function (code) { return ENGINES[code] ? engineName(ENGINES[code]) : code; },
      function () { return ENGINE; },
      function (code) { sidebarStore.setEngine(code); sidebarStore.onEngineChange(); }
    );
    engineDropdown.updateTrigger();
    pageDropdowns.push(engineDropdown);


    // 整页翻译设置(目标语言、悬浮球、呈现方式、译文样式)。
    // 键名、默认值与归一化口径全部来自 page-trans-spec.js(与内容脚本共用同一份),
    // 这里不再另写一份默认值 —— 新增设置项只需改那一处
    var pageTransState = PageTransSpec.read(null);

    function savePageTrans() {
      chrome.storage.local.set(PageTransSpec.toStore(pageTransState));
      renderStylePreviews();
    }

    // 拖动取色器时的 live 回调频率可达 60~120 次/秒,每次都写 storage 会让所有打开页面的
    // chrome.storage.onChanged 连续触发(并可能带动整页重涂),故这里节流到约 7 次/秒;
    // 抬手/取消/确认走 flushSavePageTrans() 立即补写终值,保证最终状态精确。
    var pageTransSaveTimer = null;
    function scheduleSavePageTrans() {
      if (pageTransSaveTimer) return;
      pageTransSaveTimer = setTimeout(function () {
        pageTransSaveTimer = null;
        savePageTrans();
      }, 150);
    }
    function flushSavePageTrans() {
      if (pageTransSaveTimer) { clearTimeout(pageTransSaveTimer); pageTransSaveTimer = null; }
      savePageTrans();
    }

    var pageTargetDropdown = buildDropdown(
      document.getElementById('pageTargetSelect'),
      document.getElementById('pageTargetList'),
      ['sidebar'].concat(targetOptions),
      function (code) { return code === 'sidebar' ? t('pageTransFollowSidebar') : labelOf(code); },
      function () { return pageTransState.target; },
      function (code) { pageTransState.target = code; savePageTrans(); }
    );
    pageDropdowns.push(pageTargetDropdown);

    var pageBallToggle = document.getElementById('pageBallToggle');
    pageBallToggle.addEventListener('change', function () {
      pageTransState.ball = pageBallToggle.checked;
      // 关闭悬浮球＝放弃自定义位置:一并删掉拖拽保存的坐标,下次开启回到 CSS 默认位置(右上角)。
      // 不删的话「关掉再开启」会被记忆回旧位置,与「关闭即恢复默认」的语义不符
      if (!pageTransState.ball) chrome.storage.local.remove(PageTransSpec.BALL_POS_KEY);
      savePageTrans();
    });

    // 「清除缓存」:清空网页翻译的译文缓存(全局,后台内存),并让当前标签页重译一遍。
    // 侧边栏不在某个标签页里,故先取当前窗口的活动标签页,把它的 id 交给后台;
    // 结果提示不在这里显示——后台会把清掉的条数带给那个标签页,由内容脚本弹出与悬浮球
    // 那颗按钮完全相同的那条提示(同文案、同位置、同 2 秒淡出)
    var clearCacheBtn = document.getElementById('pageTransClearCache');
    if (clearCacheBtn) {
      clearCacheBtn.addEventListener('click', function () {
        try {
          chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
            var tabId = tabs && tabs[0] ? tabs[0].id : null;
            chrome.runtime.sendMessage({ type: 'PAGE_TRANSLATE_RESET_CACHE', tabId: tabId }, function () {
              // 只关心副作用;扩展刚重载过时读一下 lastError 避免控制台报未处理错误
              if (chrome.runtime.lastError) {
                MtDebug.warn('清除缓存消息未送达(扩展可能刚被重载)', chrome.runtime.lastError);
                return;
              }
            });
          });
        } catch (e) { MtDebug.warn('清除缓存消息发送失败(点了不会有任何反应)', e); }
      });
    }

    var pageModeSelect = document.getElementById('pageModeSelect');
    var pageModeOptions = [].slice.call(pageModeSelect.querySelectorAll('.theme-mode-opt'));
    pageModeOptions.forEach(function (btn) {
      btn.addEventListener('click', function () {
        pageTransState.mode = btn.getAttribute('data-mode');
        pageModeOptions.forEach(function (b) { b.classList.toggle('active', b === btn); });
        updateStyleSectionVisibility();
        savePageTrans();
      });
    });


    // ===== 译文样式(双语对照) =====

    var styleSection = document.getElementById('pageTransStyleSection');
    var styleToggle = document.getElementById('pageTransStyleToggle');

    // 译文样式区块仅双语对照时显示,默认折叠;显隐带 max-height+opacity 过渡(参考标签页时钟条件行)
    function updateStyleSectionVisibility() {
      if (styleSection) styleSection.classList.toggle('mode-show', pageTransState.mode === 'bilingual');
    }

    if (styleToggle && styleSection) {
      styleToggle.addEventListener('click', function () {
        styleSection.classList.toggle('collapsed');
      });
    }

    // 译文样式子菜单(线条样式)折叠开关
    var styleSubgroups = ['styleGroupStyle'];
    styleSubgroups.forEach(function (id) {
      var sec = document.getElementById(id);
      if (sec) {
        var subToggle = sec.querySelector('.style-group-header');
        var subBody = sec.querySelector('.style-group-body');
        if (subToggle) subToggle.addEventListener('click', function () {
          var collapsed = sec.classList.toggle('collapsed');
          if (subBody) subBody.inert = collapsed;
        });
      }
    });

    // 取色器工厂统一走 color-picker.js(共享模块,与 newtab 三套同一份实现;这里原为「移植自标签页」的第二份)
    // 本页按 .open 展开面板、颜色经 get/set/live 回调读写,都是共享模块支持的用法,故两处实例配置无需改动
    var createColorPicker = ColorPicker.create;

    // 字体颜色 / 边框颜色:「恢复默认」按钮的状态渲染(值为空→置灰)
    function makeColorDefaultRender(btn) {
      return function (value) { btn.classList.toggle('is-default', !value); };
    }
    var pageTransFontColorDefault = document.getElementById('pageTransFontColorDefault');
    var pageTransLineColorDefault = document.getElementById('pageTransLineColorDefault');
    var fontRowRender = makeColorDefaultRender(pageTransFontColorDefault);
    var lineRowRender = makeColorDefaultRender(pageTransLineColorDefault);

    // 字体颜色:恢复默认 + 自定义取色
    pageTransFontColorDefault.addEventListener('click', function () {
      if (!pageTransState.fontColor) return;
      pageTransState.fontColor = '';
      savePageTrans();
      fontRowRender('');
    });

    // 字体色取色器:触发色块与面板都由 color-picker.js 生成
    // (触发色块追加到 .color-actions 末尾、即"恢复默认"按钮之后;面板插在 .style-color-row 之后)
    var pageTransFontPicker = createColorPicker({
      anchor: pageTransFontColorDefault.closest('.style-color-row'),
      triggerHost: pageTransFontColorDefault.parentNode,
      getColor: function () { return pageTransState.fontColor; },
      setColor: function (hex) { pageTransState.fontColor = hex; flushSavePageTrans(); },
      preview: fontRowRender,
      highlight: fontRowRender,
      // immediate=true 用于取消/关闭时恢复原色,需立即落盘;拖动时走节流
      live: function (hex, immediate) {
        pageTransState.fontColor = hex;
        if (immediate) flushSavePageTrans(); else scheduleSavePageTrans();
      }
    });

    // 边框颜色(绑定当前样式,各样式颜色独立)
    var pageTransLineColorBlock = document.getElementById('pageTransLineColorBlock');

    function lineColorCurrent() {
      return pageTransState.lineColor;
    }
    pageTransLineColorDefault.addEventListener('click', function () {
      if (!lineColorCurrent()) return;
      pageTransState.lineColor = '';
      savePageTrans();
      lineRowRender('');
    });

    // 边框色取色器:同上,触发色块追加到 .color-actions 末尾,面板插在 .style-color-row 之后
    var pageTransLinePicker = createColorPicker({
      anchor: pageTransLineColorDefault.closest('.style-color-row'),
      triggerHost: pageTransLineColorDefault.parentNode,
      getColor: lineColorCurrent,
      setColor: function (hex) { pageTransState.lineColor = hex; flushSavePageTrans(); },
      preview: lineRowRender,
      highlight: lineRowRender,
      live: function (hex, immediate) {
        pageTransState.lineColor = hex;
        if (immediate) flushSavePageTrans(); else scheduleSavePageTrans();
      }
    });

    // 带线条的样式开启时显示边框颜色块,切换样式时刷新该样式独立的颜色
    function updateLineColorBlock() {
      var hasLine = pageTransState.style !== 'none';
      if (pageTransLineColorBlock) pageTransLineColorBlock.hidden = !hasLine;
      if (hasLine) lineRowRender(lineColorCurrent());
    }

    // B 区:译文样式单选(radio 开关列表)
    var pageTransStyleSelect = document.getElementById('pageTransStyleSelect');
    var pageTransStyleRadios = [].slice.call(pageTransStyleSelect.querySelectorAll('input[name="pageTransStyle"]'));
    pageTransStyleRadios.forEach(function (radio) {
      radio.addEventListener('change', function () {
        pageTransState.style = radio.value;
        updateLineColorBlock();
        savePageTrans();
      });
    });

    // A 区:斜体 / 粗体
    var pageTransItalicToggle = document.getElementById('pageTransItalic');
    var pageTransBoldToggle = document.getElementById('pageTransBold');
    pageTransItalicToggle.addEventListener('change', function () {
      pageTransState.italic = pageTransItalicToggle.checked;
      savePageTrans();
    });
    pageTransBoldToggle.addEventListener('change', function () {
      pageTransState.bold = pageTransBoldToggle.checked;
      savePageTrans();
    });


    // 译文预览样本(按目标语言)
    var PREVIEW_SAMPLES = {
      'zh-CN': '译文预览示例', 'zh-TW': '譯文預覽範例', 'en': 'Translation preview',
      'ja': '翻訳プレビュー', 'ko': '번역 미리보기', 'fr': 'Aperçu de traduction',
      'de': 'Übersetzungsvorschau', 'es': 'Vista previa', 'ru': 'Предпросмотр перевода',
      'it': 'Anteprima di traduzione', 'pt': 'Pré-visualização', 'vi': 'Xem trước bản dịch',
      'th': 'ตัวอย่างคำแปล', 'ar': 'معاينة الترجمة', 'hi': 'अनुवाद पूर्वावलोकन',
      'nl': 'Vertalingsvoorbeeld', 'pl': 'Podgląd tłumaczenia', 'tr': 'Çeviri önizleme',
      'sv': 'Förhandsvisning', 'da': 'Oversættelsesvisning', 'fi': 'Käännösesikatselu',
      'el': 'Προεπισκόπηση μετάφρασης', 'cs': 'Náhled překladu'
    };

    // 预览文本:登记了正式样本的语言用样本,其余冷门语言回落到该语言的母语名(LANGS 自带)。
    // 不要回落到英文——目标语言选了乌克兰语、预览却显示英文,用户会以为目标语言没生效。
    // 用母语名兜底时文本仍属于目标语言及其字形,字体色/斜体/粗体/线条的演示效果一样成立,
    // 因此样本表只需登记能给出地道译文的语言,未登记不会串到别的语言。
    function previewText(code) {
      if (PREVIEW_SAMPLES[code]) return PREVIEW_SAMPLES[code];
      var entry = LANGS.find(function (l) { return l.code === code; });
      return (entry && entry.native) || code;   // 未知代码回落到代码本身(与 labelOf 同一约定)
    }

    // 实际目标语言(跟随侧边栏时取侧边栏目标语言)
    function effectiveTarget() {
      return pageTransState.target === 'sidebar'
        ? (localStorage.getItem('trans.targetLang') || 'zh-CN')
        : pageTransState.target;
    }

    // 写入内联 CSS 变量由共享模块承担(内容脚本里那份同样的实现也走它),此处只留同名别名
    var setStyleVar = DomUtils.setStyleVar;

    // 重绘各样式选项的译文预览(文本随目标语言,样式随 A 区设置与该选项的线条装饰)
    function renderStylePreviews() {
      var previews = [].slice.call(document.querySelectorAll('.style-preview'));
      if (!previews.length) return;
      var text = previewText(effectiveTarget());
      previews.forEach(function (el) {
        el.textContent = text;
        setStyleVar(el, '--pt-color', pageTransState.fontColor);
        setStyleVar(el, '--pt-italic', pageTransState.italic ? 'italic' : '');
        setStyleVar(el, '--pt-bold', pageTransState.bold ? 'bold' : '');
        setStyleVar(el, '--pt-line', pageTransState.lineColor);
      });
    }


    // 从 chrome.storage 恢复整页翻译设置
    function loadPageTransSettings() {
      chrome.storage.local.get(PageTransSpec.KEYS.concat([PageTransSpec.BALL_POS_KEY]), function (all) {
        // 键名→状态字段的映射、默认值与脏值归一都在 page-trans-spec.js 里(与内容脚本同一份)
        var loaded = PageTransSpec.read(all);
        Object.keys(loaded).forEach(function (k) { pageTransState[k] = loaded[k]; });
        // 自愈:开关处于关闭状态却仍留着坐标(旧版本关闭时不清,或导入了旧备份),顺手清掉——
        // 否则重新开启会跳到旧位置,而按「关闭即恢复默认」这个键本就不该存在。
        // 放在侧栏加载时而不是只依赖开关的 change:存量用户正是「关着且带着旧坐标」的那批人,
        // 他们开启悬浮球前必然先打开本面板,于是这一步总能先于显示发生
        if (!pageTransState.ball && all[PageTransSpec.BALL_POS_KEY]) {
          chrome.storage.local.remove(PageTransSpec.BALL_POS_KEY);
        }
        pageTargetDropdown.updateTrigger();
        pageBallToggle.checked = pageTransState.ball;
        pageModeOptions.forEach(function (b) {
          b.classList.toggle('active', b.getAttribute('data-mode') === pageTransState.mode);
        });
        pageTransItalicToggle.checked = pageTransState.italic;
        pageTransBoldToggle.checked = pageTransState.bold;
        pageTransStyleRadios.forEach(function (r) {
          r.checked = (r.value === pageTransState.style);
        });
        fontRowRender(pageTransState.fontColor);
        updateLineColorBlock();
        updateStyleSectionVisibility();
        renderStylePreviews();
      });
    }

    document.addEventListener('click', function () {
      document.querySelectorAll('.lang-select.open').forEach(function (w) { w.classList.remove('open'); });
      document.querySelectorAll('.model-list.open').forEach(function (el) { el.classList.remove('open'); });
    });

    renderEngineSection(engineFieldsEl, sidebarStore);
    renderLangUI();
    inputEl.focus();
    loadPageTransSettings();
    syncSidebarEngine();
    syncTransToStorage();
  });
})();
