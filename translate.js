// YouTube 翻译脚本：字幕翻译、评论翻译、直播聊天翻译
// 通过 window.webkit.messageHandlers 与 Python 后端通信，调用翻译 API
(function () {
  'use strict';

  // 读取插件设置（由 plugin-ui.js 维护，含 translate 开关、目标语言、字号）
  function getSettings() {
    return window.__ytPluginSettings || {};
  }

  function isEnabled() {
    return getSettings().translate !== false;
  }

  function getTarget() {
    return getSettings().translateTarget || 'zh-CN';
  }

  function getFontSize() {
    return getSettings().translateFontSize || '1.08em';
  }

  // 已翻译缓存，避免重复翻译
  const translateCache = new Map();

  // 向 Python 请求翻译（异步）
  function requestTranslate(text) {
    return new Promise((resolve) => {
      if (!text || !text.trim()) { resolve(''); return; }
      if (translateCache.has(text)) { resolve(translateCache.get(text)); return; }
      if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.translate) {
        window.webkit.messageHandlers.translate.postMessage(JSON.stringify({
          text: text,
          target: getTarget(),
        }));
        window.__pendingTranslate = window.__pendingTranslate || new Map();
        window.__pendingTranslate.set(text, resolve);
        // 兜底：3 秒无响应就原样返回
        setTimeout(() => {
          if (window.__pendingTranslate && window.__pendingTranslate.has(text)) {
            const r = window.__pendingTranslate.get(text);
            window.__pendingTranslate.delete(text);
            r(text);
          }
        }, 3000);
      } else {
        resolve(text);
      }
    });
  }

  // Python 后端返回翻译结果的回调
  window.__onTranslateResult = function (original, translated) {
    translateCache.set(original, translated);
    if (window.__pendingTranslate && window.__pendingTranslate.has(original)) {
      const r = window.__pendingTranslate.get(original);
      window.__pendingTranslate.delete(original);
      r(translated || original);
    }
  };

  // ============ 字幕翻译：直接在 YouTube 原生字幕上改 ============

  // 获取字幕设置（现在只关心是否显示原文，其余样式完全交给 YouTube 原生字幕）
  function getSubtitleSettings() {
    const s = getSettings();
    return {
      showOriginal: s.subtitleShowOriginal === true,
    };
  }

  // 获取字幕窗口容器（兼容不同版本）
  function getCaptionWindow() {
    return document.querySelector('.caption-window')
      || document.querySelector('.ytp-caption-window')
      || document.querySelector('.ytp-caption-window-container');
  }

  // 获取当前「可见」的字幕段（YouTube 通过 rect 控制显隐，隐藏的段 rect 为空）
  function getVisibleSegments() {
    const win = getCaptionWindow();
    if (!win) return [];
    const segs = win.querySelectorAll('.ytp-caption-segment');
    const visible = [];
    for (const seg of segs) {
      if (seg.getClientRects().length > 0) visible.push(seg);
    }
    return visible;
  }

  // 当前正在处理（翻译中）的整句原文，避免重复请求
  let pendingCaptionText = null;

  // 翻译字幕：按「当前可见的完整一句」为单位翻译，一次性替换
  function translateSubtitles() {
    if (!isEnabled()) return;
    const cfg = getSubtitleSettings();

    // 当前可见的字幕段
    const visibleSegs = getVisibleSegments();
    if (!visibleSegs.length) {
      // 没有可见字幕，重置待处理状态
      pendingCaptionText = null;
      return;
    }

    // 合并所有可见段为完整一句
    let fullText = '';
    for (const seg of visibleSegs) {
      fullText += seg.textContent;
    }
    fullText = fullText.replace(/\s+/g, ' ').trim();
    if (!fullText) return;

    // 已翻译标记存在且等于当前整句 → 已经处理过，跳过
    const firstSeg = visibleSegs[0];
    const doneText = firstSeg.getAttribute('data-yt-caption-done');
    if (doneText === fullText) return;

    // 如果正在翻译同一句，跳过（等结果回来）
    if (pendingCaptionText === fullText) return;

    // 整句已经在缓存里 → 直接替换
    if (translateCache.has(fullText)) {
      const cached = translateCache.get(fullText);
      if (cached && cached !== fullText) {
        applyCaptionTranslation(visibleSegs, fullText, cached, cfg);
      }
      return;
    }

    // 发起整句翻译
    pendingCaptionText = fullText;
    requestTranslate(fullText).then((translated) => {
      pendingCaptionText = null;
      if (!translated || translated === fullText) return;
      // 翻译回来时，字幕可能已经切到下一句了，重新取当前可见段校验
      const nowSegs = getVisibleSegments();
      if (!nowSegs.length) return;
      let nowText = '';
      for (const seg of nowSegs) nowText += seg.textContent;
      nowText = nowText.replace(/\s+/g, ' ').trim();
      if (nowText === fullText) {
        applyCaptionTranslation(nowSegs, fullText, translated, cfg);
      }
    });
  }

  // 应用整句译文：第一个可见段放完整译文，其余可见段清空（避免断行/错位/堆积）
  function applyCaptionTranslation(visibleSegs, original, translated, cfg) {
    if (!visibleSegs.length) return;
    const first = visibleSegs[0];
    // 在第一个段上记录「整句原文」标记，用于去重
    first.setAttribute('data-yt-caption-done', original);
    // 所有可见段都打上 translated 标记（供诊断/还原）
    for (const seg of visibleSegs) {
      seg.setAttribute('data-yt-original', original);
      seg.setAttribute('data-yt-translated', '1');
    }
    // 第一个段显示译文（或原文+译文），其余段清空
    if (cfg.showOriginal) {
      first.textContent = original + '\n' + translated;
    } else {
      first.textContent = translated;
    }
    for (let i = 1; i < visibleSegs.length; i++) {
      visibleSegs[i].textContent = '';
    }
  }

  // 自动翻译评论：直接替换原文为中文（可一键还原）
  async function translateComment(el) {
    const textEl = el.querySelector('#content-text');
    if (!textEl) return;
    if (!isEnabled()) {
      restoreComment(el);
      return;
    }
    const original = textEl.textContent.trim();
    if (!original || original.length < 2) return;
    if (el.getAttribute('data-yt-translated') === '1') return;
    el.setAttribute('data-yt-translated', '1');
    const translated = await requestTranslate(original);
    if (!translated || translated === original) return;
    el.setAttribute('data-yt-original', original);
    textEl.textContent = translated;
  }

  // 还原评论原文
  function restoreComment(el) {
    const original = el.getAttribute('data-yt-original');
    if (original) {
      const textEl = el.querySelector('#content-text');
      if (textEl) textEl.textContent = original;
      el.removeAttribute('data-yt-original');
      el.removeAttribute('data-yt-translated');
    }
  }

  // 翻译直播聊天消息
  async function translateChatMessage(el) {
    const msgEl = el.querySelector('#message');
    if (!msgEl) return;
    if (!isEnabled()) {
      const original = el.getAttribute('data-yt-original');
      if (original) {
        msgEl.textContent = original;
        el.removeAttribute('data-yt-original');
        el.removeAttribute('data-yt-translated');
      }
      return;
    }
    const original = msgEl.textContent.trim();
    if (!original || original.length < 2) return;
    if (el.getAttribute('data-yt-translated') === '1') return;
    el.setAttribute('data-yt-translated', '1');
    const translated = await requestTranslate(original);
    if (!translated || translated === original) return;
    el.setAttribute('data-yt-original', original);
    msgEl.textContent = translated;
  }

  // 定时扫描并翻译
  let commentTimer = null;
  let chatTimer = null;
  let subtitleTimer = null;

  function startTranslation() {
    // 字幕翻译：每 300ms 轮询一次，直接改原生字幕
    subtitleTimer = setInterval(translateSubtitles, 300);
    // 评论翻译
    commentTimer = setInterval(() => {
      document.querySelectorAll('ytd-comment-thread-renderer #comment, ytd-comment-renderer').forEach(translateComment);
    }, 2000);
    // 聊天翻译
    chatTimer = setInterval(() => {
      document.querySelectorAll('yt-live-chat-text-message-renderer').forEach(translateChatMessage);
    }, 1500);
  }

  // 等待页面就绪后启动
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startTranslation);
  } else {
    startTranslation();
  }
})();
