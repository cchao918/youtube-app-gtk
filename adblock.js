// YouTube 广告拦截脚本：广告检测 + 强制跳过 + CSS 隐藏
// 注意：不 hook fetch/XHR/JSON.parse（会触发 WebKitGTK 2.54 WebLoaderStrategy 崩溃）。
// 前贴片/中插广告拦截策略：监控播放器广告状态，检测到广告立即跳过/快进。
(function () {
  'use strict';

  function getSettings() {
    return window.__ytPluginSettings || {};
  }
  function isEnabled() {
    return getSettings().adblock !== false;
  }

  // ---------- 广告状态检测 ----------
  // 优先用播放器 API getAdState()，兜底用 DOM 类名 .ad-showing / .ad-interrupting
  function getPlayer() {
    return document.querySelector('#movie_player') || document.querySelector('.html5-video-player') || null;
  }

  function isAdPlaying() {
    const p = getPlayer();
    if (p) {
      // API 方式：player_.getAdState() 返回 0=正片，1/2/3=广告（前置/中插/可跳过倒计时）
      try {
        if (p.player_ && typeof p.player_.getAdState === 'function') {
          if (p.player_.getAdState() !== 0) return true;
        }
      } catch (e) {}
      // DOM 方式：容器类名 ad-showing / ad-interrupting
      try {
        const cls = typeof p.className === 'string' ? p.className : '';
        if (cls.indexOf('ad-showing') !== -1 || cls.indexOf('ad-interrupting') !== -1) return true;
      } catch (e) {}
    }
    // 兜底：全局 .ad-showing
    return !!document.querySelector('.ad-showing');
  }

  // ---------- 1. 跳过广告：点跳过按钮 / 快进到广告结尾 ----------
  function skipAd() {
    if (!isEnabled()) return;
    // 未在广告状态则直接返回
    if (!isAdPlaying()) return;

    // 1) 优先点"跳过广告"按钮（可跳过广告）
    const skipBtn = document.querySelector('.ytp-ad-skip-button, .ytp-skip-ad-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button-text');
    if (skipBtn) {
      try { skipBtn.click(); } catch (e) {}
    }

    // 2) 不可跳过广告：把广告视频瞬间快进到结尾
    const video = document.querySelector('video.video-stream, video.html5-main-video, video');
    if (video && isFinite(video.duration) && video.duration > 0) {
      try {
        // 设到 duration 附近（略减 0.5s 避免直接触发 ended 逻辑异常）
        if (video.currentTime < video.duration - 0.5) {
          video.currentTime = video.duration - 0.3;
        }
      } catch (e) {}
    }

    // 3) 有"关闭广告"按钮也点
    const dismiss = document.querySelector('.ytp-ad-overlay-close-button, .ytp-ad-overlay-close-container, button[aria-label*="关闭"], button[aria-label*="Close"]');
    if (dismiss) { try { dismiss.click(); } catch (e) {} }
  }

  // ---------- 2. CSS 隐藏广告元素 ----------
  function injectAdblockStyles() {
    if (document.getElementById('yt-adblock-style')) return;
    const style = document.createElement('style');
    style.id = 'yt-adblock-style';
    style.textContent = `
      .ytp-ad-module, .ytp-ad-player-overlay, .ytp-ad-image-overlay,
      .ytp-ad-text-overlay, .ytp-ad-skip-button-container, .ytp-ad-skip-button-slot,
      ytd-ad-slot-renderer, ytd-display-ad-renderer, ytd-promoted-video-renderer,
      ytd-in-feed-ad-layout-renderer, ytd-banner-promo-renderer,
      ytd-statement-banner-renderer, ytd-promoted-sparkles-web-renderer,
      #player-ads, .ytd-display-ad-renderer, .ytp-ad-progress,
      ytd-companion-slot-renderer, .ytp-ad-player-overlay-layout,
      ytd-promoted-sparkles-text-search-renderer, #masthead-ad,
      .ytd-video-masthead-ad-v3-renderer, #offer-module,
      ytd-player-legacy-desktop-watch-ads-renderer,
      ytd-ads-engagement-panel-content-renderer,
      ytd-action-companion-ad-renderer { display: none !important; }
    `;
    document.head.appendChild(style);
  }

  // ---------- 3. 定时检测 + 跳过 ----------
  function startAdblock() {
    injectAdblockStyles();
    // 高频检测（150ms）：广告一出现立即跳过，覆盖前贴片/中插/不可跳过广告
    setInterval(skipAd, 150);
    // 定期清理残留广告元素
    setInterval(() => {
      if (!isEnabled()) return;
      const ads = document.querySelectorAll('.ytp-ad-module, ytd-ad-slot-renderer, ytd-display-ad-renderer, #player-ads, ytd-action-companion-ad-renderer');
      ads.forEach(a => { a.style.display = 'none'; });
    }, 1000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startAdblock);
  } else {
    startAdblock();
  }
})();
