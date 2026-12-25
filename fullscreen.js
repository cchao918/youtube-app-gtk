// 全屏：拦截播放器全屏按钮，实现「影院模式 + 窗口全屏 + 隐藏 UI」三合一
// 背景：WebKitGTK 2.54 在 Deepin 25 上 HTML5 requestFullscreen 必崩（SIGABRT），
//       已在 Python 端 settings.set_enable_fullscreen(False) 禁用整个全屏 API。
// 方案：点击全屏按钮 → 切影院模式(ytp-size-button) + 加 body 全屏 class(隐藏UI)
//       → 通知 Python 让 Gtk 窗口全屏。
// 关键：CSS 只用 display:none 隐藏周边 UI + 撑满播放器容器，
//       绝不改 video 的 position/transform（会破坏 WebKitGTK 视频合成层导致黑屏）。
(function () {
  'use strict';

  let lastToggleTime = 0;
  const FULLSCREEN_CLASS = 'yt-app-native-fullscreen';

  function requestWindowFullscreen(action, source) {
    const now = Date.now();
    if ((now - lastToggleTime) < 400) {
      return;
    }
    lastToggleTime = now;
    if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.fullscreen) {
      window.webkit.messageHandlers.fullscreen.postMessage((action || 'toggle') + '@' + (source || 'unknown'));
    }
  }

  // 检测是否点击了全屏按钮（兼容 shadow DOM retargeting）
  function isFullscreenButton(target) {
    if (!target) return false;
    const cls = (typeof target.className === 'string') ? target.className : '';
    if (cls && cls.indexOf('ytp-fullscreen-button') !== -1) return true;
    let title = '';
    try { title = target.getAttribute && target.getAttribute('title') || ''; } catch (e) {}
    const t = title.toLowerCase();
    if (t && (t.indexOf('full screen') !== -1 || t.indexOf('全屏') !== -1 || t.indexOf('fullscreen') !== -1)) return true;
    let aria = '';
    try { aria = target.getAttribute && target.getAttribute('aria-label') || ''; } catch (e) {}
    const a = aria.toLowerCase();
    if (a && (a.indexOf('full screen') !== -1 || a.indexOf('全屏') !== -1)) return true;
    return false;
  }

  // 注入全屏样式（只隐藏周边 UI + 撑满播放器容器，不动 video 合成层）
  function ensureFullscreenStyle() {
    if (document.getElementById('yt-app-fullscreen-style')) return;
    const style = document.createElement('style');
    style.id = 'yt-app-fullscreen-style';
    style.textContent = `
      /* 全屏模式：隐藏所有非视频 UI，让播放器独占窗口 */
      body.${FULLSCREEN_CLASS} #masthead-container,
      body.${FULLSCREEN_CLASS} ytd-masthead,
      body.${FULLSCREEN_CLASS} #header,
      body.${FULLSCREEN_CLASS} #guide,
      body.${FULLSCREEN_CLASS} ytd-mini-guide-renderer,
      body.${FULLSCREEN_CLASS} tp-yt-app-drawer,
      body.${FULLSCREEN_CLASS} #secondary,
      body.${FULLSCREEN_CLASS} ytd-watch-metadata,
      body.${FULLSCREEN_CLASS} #below,
      body.${FULLSCREEN_CLASS} #comments,
      body.${FULLSCREEN_CLASS} #related,
      body.${FULLSCREEN_CLASS} #chips-wrapper,
      body.${FULLSCREEN_CLASS} #bottom-grid,
      body.${FULLSCREEN_CLASS} ytd-comments,
      body.${FULLSCREEN_CLASS} #player-ads,
      body.${FULLSCREEN_CLASS} #topbar,
      body.${FULLSCREEN_CLASS} #voice-search-button,
      body.${FULLSCREEN_CLASS} ytd-topbar-menu-button-renderer {
        display: none !important;
      }
      /* 全屏背景纯黑，避免任何残留留白显示为白色 */
      body.${FULLSCREEN_CLASS},
      body.${FULLSCREEN_CLASS} ytd-app,
      body.${FULLSCREEN_CLASS} #page-manager,
      body.${FULLSCREEN_CLASS} ytd-watch-flexy,
      body.${FULLSCREEN_CLASS} #columns,
      body.${FULLSCREEN_CLASS} #primary,
      body.${FULLSCREEN_CLASS} #primary-inner {
        background: #000 !important;
      }
      /* 播放器容器铺满整个视口（只改外层容器布局，不改 video 合成层） */
      body.${FULLSCREEN_CLASS} #columns,
      body.${FULLSCREEN_CLASS} #primary,
      body.${FULLSCREEN_CLASS} #primary-inner,
      body.${FULLSCREEN_CLASS} ytd-watch-flexy,
      body.${FULLSCREEN_CLASS} #page-manager,
      body.${FULLSCREEN_CLASS} ytd-app {
        padding: 0 !important;
        margin: 0 !important;
        max-width: 100% !important;
        max-height: 100vh !important;
      }
      /* 播放器容器撑满整个视口，视频在其中按 16:9 居中（上下留白为黑，非白） */
      body.${FULLSCREEN_CLASS} #player-container,
      body.${FULLSCREEN_CLASS} #player-container-inner,
      body.${FULLSCREEN_CLASS} #player-theater-container {
        width: 100vw !important;
        height: 100vh !important;
        max-height: 100vh !important;
        margin: 0 !important;
        padding: 0 !important;
        background: #000 !important;
      }
      body.${FULLSCREEN_CLASS} {
        overflow: hidden !important;
        background: #000 !important;
      }
    `;
    document.head.appendChild(style);
  }

  // 切换影院模式：点击 .ytp-size-button（尺寸按钮）
  function toggleTheaterMode() {
    const btn = document.querySelector('.ytp-size-button');
    if (btn && typeof btn.click === 'function') {
      try {
        btn.click();
        return true;
      } catch (e) {}
    }
    return false;
  }

  // 判断当前是否处于影院模式
  function isTheaterMode() {
    const flexy = document.querySelector('ytd-watch-flexy');
    return !!(flexy && flexy.hasAttribute && flexy.hasAttribute('theater'));
  }

  // 记录进入全屏前的影院模式状态，用于退出时还原
  let wasTheaterBefore = false;

  // 进入全屏：加 class（隐藏 UI）+ 切影院模式 + 通知窗口全屏
  function enterFullscreen(source) {
    ensureFullscreenStyle();
    document.body.classList.add(FULLSCREEN_CLASS);
    // 直接给 html/body 设黑背景，彻底消除顶部/底部白条
    document.documentElement.style.background = '#000';
    document.body.style.background = '#000';
    // 记录进入前影院模式状态，进入全屏时统一切到影院模式（若已是则不重复切）
    wasTheaterBefore = isTheaterMode();
    if (!wasTheaterBefore) {
      toggleTheaterMode();
    }
    requestWindowFullscreen('enter', source);
  }

  // 退出全屏：移除 class + 还原影院模式 + 通知窗口退出
  function exitFullscreen(source) {
    document.body.classList.remove(FULLSCREEN_CLASS);
    document.documentElement.style.background = '';
    document.body.style.background = '';
    // 还原到进入全屏前的影院模式状态（进入前不是影院模式则退出影院模式）
    if (isTheaterMode() !== wasTheaterBefore) {
      toggleTheaterMode();
    }
    requestWindowFullscreen('exit', source);
  }

  function isFullscreenActive() {
    return document.body.classList.contains(FULLSCREEN_CLASS);
  }

  // 全局捕获阶段拦截点击：检测到全屏按钮时接管处理
  document.addEventListener('click', function (e) {
    let path = [];
    try { path = e.composedPath ? e.composedPath() : [e.target]; } catch (err) { path = [e.target]; }
    let hit = false;
    for (let i = 0; i < path.length; i++) {
      if (isFullscreenButton(path[i])) { hit = true; break; }
    }
    if (hit) {
      e.preventDefault();
      e.stopPropagation();
      if (isFullscreenActive()) {
        exitFullscreen('click');
      } else {
        enterFullscreen('click');
      }
    }
  }, true);

  // 双击视频切换全屏
  document.addEventListener('dblclick', function (e) {
    const v = e.target;
    if (v && v.tagName && v.tagName.toLowerCase() === 'video') {
      e.preventDefault();
      e.stopPropagation();
      if (isFullscreenActive()) {
        exitFullscreen('dblclick');
      } else {
        enterFullscreen('dblclick');
      }
    }
  }, true);

  // 键盘 f 键切换全屏
  document.addEventListener('keydown', function (e) {
    if (e.key && e.key.toLowerCase() === 'f' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      const t = e.target && e.target.tagName ? e.target.tagName.toLowerCase() : '';
      if (t !== 'input' && t !== 'textarea') {
        e.preventDefault();
        e.stopPropagation();
        if (isFullscreenActive()) {
          exitFullscreen('key-f');
        } else {
          enterFullscreen('key-f');
        }
      }
    }
  }, true);

  // 按 Esc 退出全屏
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && isFullscreenActive()) {
      exitFullscreen('esc');
    }
  }, true);

  // 诊断：响应 Python 的查询，返回当前全屏状态
  window.__ytGetFullscreenState = function () {
    return {
      active: isFullscreenActive(),
      theater: (function () {
        const flexy = document.querySelector('ytd-watch-flexy');
        return !!(flexy && flexy.hasAttribute && flexy.hasAttribute('theater'));
      })(),
      bodyClass: document.body.className,
    };
  };
})();
