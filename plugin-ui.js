// 插件 UI：在 YouTube 播放器控制栏注入图标 + 浮层配置面板
// 注意：YouTube 启用了 Trusted Types，禁止 innerHTML，全部用 DOM API 构建
(function () {
  'use strict';

  const DEFAULTS = {
    adblock: true,
    translate: true,
    sponsorblock: true,
    translateTarget: 'zh-CN',
    translateFontSize: '1.08em',
    // 字幕设置
    subtitleColor: '#ffd60a',
    subtitleFontSize: '1.15em',
    subtitleShowOriginal: false,
    subtitleMaxWidth: '100%',
    subtitleBold: true,
    subtitleBackground: 'transparent',
    sbCategories: {
      sponsor: true, selfpromo: true, interaction: true,
      intro: true, outro: true, preview: true, music_offtopic: true,
    },
  };

  function loadSettings() {
    try {
      const saved = localStorage.getItem('yt-plugin-settings');
      if (saved) {
        const parsed = JSON.parse(saved);
        // 迁移：旧版本默认显示原文，现改为默认替换（不显示原文）
        if (parsed.subtitleShowOriginal === true && !parsed.__migratedReplaceSubtitle) {
          parsed.subtitleShowOriginal = false;
          parsed.__migratedReplaceSubtitle = true;
          try { localStorage.setItem('yt-plugin-settings', JSON.stringify(parsed)); } catch (e) {}
        }
        return Object.assign({}, DEFAULTS, parsed, {
          sbCategories: Object.assign({}, DEFAULTS.sbCategories, parsed.sbCategories || {}),
        });
      }
    } catch (e) {}
    return Object.assign({}, DEFAULTS, { sbCategories: Object.assign({}, DEFAULTS.sbCategories) });
  }

  function saveSettings(s) {
    try {
      localStorage.setItem('yt-plugin-settings', JSON.stringify(s));
    } catch (e) {}
    window.__ytPluginSettings = s;
    if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.settings) {
      window.webkit.messageHandlers.settings.postMessage(JSON.stringify(s));
    }
  }

  let settings = loadSettings();
  window.__ytPluginSettings = settings;
  if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.settings) {
    window.webkit.messageHandlers.settings.postMessage(JSON.stringify(settings));
  }

  // ---------- 工具：创建元素 ----------
  function el(tag, props, children) {
    const e = document.createElement(tag);
    if (props) {
      for (const k in props) {
        if (k === 'style' && typeof props[k] === 'object') {
          Object.assign(e.style, props[k]);
        } else if (k === 'text') {
          e.textContent = props[k];
        } else if (k === 'class') {
          e.className = props[k];
        } else if (k.startsWith('on')) {
          e.addEventListener(k.slice(2).toLowerCase(), props[k]);
        } else {
          e.setAttribute(k, props[k]);
        }
      }
    }
    if (children) {
      children.forEach(c => { if (c) e.appendChild(c); });
    }
    return e;
  }

  function makeSVG() {
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '22');
    svg.setAttribute('height', '22');
    svg.setAttribute('fill', 'none');
    svg.style.pointerEvents = 'none';
    const shield = document.createElementNS(svgNS, 'path');
    shield.setAttribute('d', 'M12 2L20 5v6c0 5-3.5 9.5-8 11-4.5-1.5-8-6-8-11V5l8-3z');
    shield.setAttribute('fill', '#4285f4');
    shield.setAttribute('stroke', '#fff');
    shield.setAttribute('stroke-width', '1.2');
    const clock = document.createElementNS(svgNS, 'path');
    clock.setAttribute('d', 'M12 6.5v5l3.5 2');
    clock.setAttribute('stroke', '#fff');
    clock.setAttribute('stroke-width', '1.6');
    clock.setAttribute('fill', 'none');
    clock.setAttribute('stroke-linecap', 'round');
    svg.appendChild(shield);
    svg.appendChild(clock);
    return svg;
  }

  // ---------- 控制栏图标 ----------
  // 递归穿透任意深度 shadow DOM 查找播放器控制栏
  function _queryInShadow(root, selector) {
    // 先在当前 root 查
    const found = root.querySelector(selector);
    if (found) return found;
    // 递归进入所有 shadow root
    const all = root.querySelectorAll('*');
    for (const node of all) {
      if (node.shadowRoot) {
        const r = _queryInShadow(node.shadowRoot, selector);
        if (r) return r;
      }
    }
    return null;
  }

  function findControls() {
    // 常规路径
    let controls = document.querySelector('.ytp-right-controls');
    if (controls) return controls;
    // 从 document 全局递归穿透所有 shadow DOM
    return _queryInShadow(document, '.ytp-right-controls');
  }

  function createControlIcon() {
    if (document.getElementById('yt-plugin-btn')) return;
    // 同时检查 shadow 内的重复按钮
    const controls = findControls();
    if (!controls) return;

    // 若 shadow root 内已存在按钮，不重复添加
    if (controls.querySelector('#yt-plugin-btn')) return;

    const btn = el('button', {
      id: 'yt-plugin-btn',
      class: 'ytp-button',
      title: 'YouTube 插件设置',
      style: { width: 'auto', height: '100%', padding: '0 6px', display: 'inline-flex', alignItems: 'center' },
    });
    btn.appendChild(makeSVG());
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      togglePanel();
    });
    controls.insertBefore(btn, controls.firstChild);
  }

  // ---------- 开关组件 ----------
  function makeSwitch(key, checked) {
    const label = el('label', { class: 'yt-switch' });
    const input = el('input', { type: 'checkbox' });
    input.checked = checked;
    input.setAttribute('data-toggle', key);
    input.addEventListener('change', () => {
      settings[key] = input.checked;
      saveSettings(settings);
    });
    const slider = el('span', { class: 'yt-slider' });
    label.appendChild(input);
    label.appendChild(slider);
    return label;
  }

  function makeToggleRow(key, labelText, desc) {
    const row = el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 0', borderBottom: '1px solid #eee' } });
    const textBox = el('div');
    textBox.appendChild(el('div', { text: labelText, style: { fontWeight: '600' } }));
    textBox.appendChild(el('div', { text: desc, style: { fontSize: '12px', color: '#888' } }));
    row.appendChild(textBox);
    row.appendChild(makeSwitch(key, settings[key]));
    return row;
  }

  function makeSelect(key, options) {
    const sel = el('select', { style: { padding: '4px 8px', border: '1px solid #ccc', borderRadius: '6px' } });
    options.forEach(opt => {
      const o = el('option', { value: opt.value, text: opt.label });
      if (settings[key] === opt.value) o.selected = true;
      sel.appendChild(o);
    });
    sel.addEventListener('change', () => {
      settings[key] = sel.value;
      saveSettings(settings);
    });
    return sel;
  }

  function makeSbCheckbox(key, labelText) {
    const label = el('label', { style: { display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 0', fontSize: '13px' } });
    const cb = el('input', { type: 'checkbox' });
    cb.checked = settings.sbCategories[key];
    cb.setAttribute('data-sbcat', key);
    cb.addEventListener('change', () => {
      settings.sbCategories[key] = cb.checked;
      saveSettings(settings);
    });
    label.appendChild(cb);
    label.appendChild(el('span', { text: labelText }));
    return label;
  }

  // 颜色选择器
  function makeColorInput(key) {
    const wrap = el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } });
    const colorInput = el('input', { type: 'color', value: settings[key] || '#ffd60a', style: { width: '36px', height: '28px', border: 'none', padding: '0', background: 'none', cursor: 'pointer' } });
    colorInput.addEventListener('input', () => {
      settings[key] = colorInput.value;
      saveSettings(settings);
    });
    wrap.appendChild(colorInput);
    return wrap;
  }

  // 文本输入框
  function makeTextInput(key, placeholder) {
    const input = el('input', { type: 'text', value: settings[key] || '', placeholder: placeholder, style: { width: '100px', padding: '4px 8px', border: '1px solid #ccc', borderRadius: '6px', fontSize: '13px' } });
    input.addEventListener('change', () => {
      settings[key] = input.value;
      saveSettings(settings);
    });
    return input;
  }

  // 通用行（标签 + 控件）
  function makeRow(labelText, control) {
    const row = el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 0' } });
    row.appendChild(el('span', { text: labelText }));
    row.appendChild(control);
    return row;
  }

  // ---------- 配置面板 ----------
  function createPanel() {
    if (document.getElementById('yt-plugin-panel')) return;
    const panel = el('div', {
      id: 'yt-plugin-panel',
      style: {
        position: 'fixed', top: '80px', right: '16px', width: '320px', maxHeight: '80vh',
        overflowY: 'auto', background: '#fff', color: '#333', borderRadius: '12px',
        boxShadow: '0 8px 30px rgba(0,0,0,0.3)', zIndex: '999999', padding: '16px',
        fontFamily: "'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif", fontSize: '14px',
        display: 'none',
      },
    });

    // 标题栏
    const header = el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' } });
    header.appendChild(el('div', { text: '⚙ 插件设置', style: { fontSize: '16px', fontWeight: '700', color: '#4285f4' } }));
    const closeBtn = el('button', { id: 'yt-panel-close', text: '✕', style: { border: 'none', background: 'none', fontSize: '18px', cursor: 'pointer', color: '#999' } });
    closeBtn.addEventListener('click', () => { panel.style.display = 'none'; });
    header.appendChild(closeBtn);
    panel.appendChild(header);

    // 主要功能
    panel.appendChild(el('div', { text: '主要功能', style: { fontWeight: '700', color: '#4285f4', margin: '8px 0 4px' } }));
    panel.appendChild(makeToggleRow('adblock', '🛡 广告拦截', '拦截视频/横幅广告'));
    panel.appendChild(makeToggleRow('translate', '🌐 字幕/评论翻译', '自动翻译为中文'));
    panel.appendChild(makeToggleRow('sponsorblock', '⏭ 跳过赞助片段', '自动跳过赞助/片头片尾'));

    // 翻译设置
    panel.appendChild(el('div', { text: '翻译设置', style: { fontWeight: '700', color: '#4285f4', margin: '14px 0 4px' } }));
    const langRow = el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 0' } });
    langRow.appendChild(el('span', { text: '目标语言' }));
    langRow.appendChild(makeSelect('translateTarget', [
      { value: 'zh-CN', label: '简体中文' }, { value: 'zh-TW', label: '繁体中文' },
      { value: 'en', label: 'English' }, { value: 'ja', label: '日本語' },
    ]));
    panel.appendChild(langRow);

    const sizeRow = el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 0' } });
    sizeRow.appendChild(el('span', { text: '翻译字号' }));
    sizeRow.appendChild(makeSelect('translateFontSize', [
      { value: '1em', label: '标准' }, { value: '1.08em', label: '较大' },
      { value: '1.2em', label: '大' }, { value: '1.35em', label: '特大' },
    ]));
    panel.appendChild(sizeRow);

    // 字幕设置
    panel.appendChild(el('div', { text: '字幕设置', style: { fontWeight: '700', color: '#4285f4', margin: '14px 0 4px' } }));
    panel.appendChild(makeRow('显示原文', makeSwitch('subtitleShowOriginal', settings.subtitleShowOriginal !== false)));
    panel.appendChild(makeRow('字幕颜色', makeColorInput('subtitleColor')));
    panel.appendChild(makeRow('字幕字号', makeSelect('subtitleFontSize', [
      { value: '0.9em', label: '较小' }, { value: '1em', label: '标准' },
      { value: '1.15em', label: '较大' }, { value: '1.3em', label: '大' }, { value: '1.5em', label: '特大' },
    ])));
    panel.appendChild(makeRow('加粗', makeSwitch('subtitleBold', settings.subtitleBold !== false)));
    panel.appendChild(makeRow('字幕宽度', makeSelect('subtitleMaxWidth', [
      { value: '100%', label: '100%' }, { value: '80%', label: '80%' },
      { value: '60%', label: '60%' }, { value: '40%', label: '40%' },
    ])));

    // SponsorBlock 类别
    panel.appendChild(el('div', { text: '跳过片段类型', style: { fontWeight: '700', color: '#4285f4', margin: '14px 0 4px' } }));
    panel.appendChild(makeSbCheckbox('sponsor', '赞助广告'));
    panel.appendChild(makeSbCheckbox('selfpromo', '自我推广'));
    panel.appendChild(makeSbCheckbox('interaction', '订阅提醒'));
    panel.appendChild(makeSbCheckbox('intro', '片头'));
    panel.appendChild(makeSbCheckbox('outro', '片尾'));
    panel.appendChild(makeSbCheckbox('preview', '预告'));
    panel.appendChild(makeSbCheckbox('music_offtopic', '非音乐片段'));

    panel.appendChild(el('div', { text: '设置自动保存，部分更改需刷新页面生效', style: { marginTop: '14px', fontSize: '12px', color: '#999', textAlign: 'center' } }));

    document.body.appendChild(panel);
  }

  function togglePanel() {
    const panel = document.getElementById('yt-plugin-panel');
    if (!panel) return;
    panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
  }

  // ---------- 样式 ----------
  function injectStyles() {
    if (document.getElementById('yt-plugin-style')) return;
    const style = el('style', { id: 'yt-plugin-style' });
    style.textContent = `
      .yt-switch { position:relative; display:inline-block; width:42px; height:24px; }
      .yt-switch input { opacity:0; width:0; height:0; }
      .yt-slider { position:absolute; cursor:pointer; top:0; left:0; right:0; bottom:0;
        background:#ccc; border-radius:24px; transition:.3s; }
      .yt-slider:before { content:''; position:absolute; height:18px; width:18px; left:3px; bottom:3px;
        background:#fff; border-radius:50%; transition:.3s; }
      .yt-switch input:checked + .yt-slider { background:#4285f4; }
      .yt-switch input:checked + .yt-slider:before { transform:translateX(18px); }
      #yt-plugin-panel select:focus, #yt-plugin-panel input:focus { outline:none; }
    `;
    document.head.appendChild(style);
  }

  // ---------- 启动 ----------
  function startUI() {
    injectStyles();
    createPanel();
    const observer = new MutationObserver(() => {
      createControlIcon();
    });
    observer.observe(document.body, { subtree: true, childList: true });
    createControlIcon();
    // 额外：定期检查（播放器延迟渲染场景）
    setInterval(createControlIcon, 2000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startUI);
  } else {
    startUI();
  }
})();
