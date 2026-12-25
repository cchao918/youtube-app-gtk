// SponsorBlock 核心功能：跳过赞助/订阅提醒/片头片尾等片段
// 使用 SponsorBlock 公开 API 获取社区标记的片段
(function () {
  'use strict';

  const API_BASE = 'https://sponsor.ajay.app';
  const ALL_CATEGORIES = ['sponsor', 'selfpromo', 'interaction', 'intro', 'outro', 'preview', 'music_offtopic'];

  // 读取插件设置
  function getSettings() {
    return window.__ytPluginSettings || {};
  }

  function isEnabled() {
    return getSettings().sponsorblock !== false;
  }

  function getCategories() {
    const sb = getSettings().sbCategories;
    if (!sb) return ALL_CATEGORIES;
    return ALL_CATEGORIES.filter(c => sb[c] !== false);
  }

  let currentVideoId = null;
  let segments = [];
  let lastSkipped = null;
  let video = null;

  function getVideoId() {
    const params = new URLSearchParams(window.location.search);
    if (params.get('v')) return params.get('v');
    const m = window.location.pathname.match(/^\/(shorts|embed|live)\/([a-zA-Z0-9_-]{11})/);
    if (m) return m[2];
    return null;
  }

  // 从 SponsorBlock API 获取片段
  async function fetchSegments(videoId) {
    const cats = getCategories();
    if (!cats.length) return [];
    try {
      const resp = await fetch(`${API_BASE}/api/skipSegments?videoID=${videoId}&categories=${encodeURIComponent(JSON.stringify(cats))}`);
      if (!resp.ok) return [];
      const data = await resp.json();
      return data.map(s => ({ start: s.segment[0], end: s.segment[1], category: s.category }));
    } catch (e) {
      return [];
    }
  }

  function getVideo() {
    if (video) return video;
    video = document.querySelector('video');
    return video;
  }

  // 检查当前时间是否在需要跳过的片段内
  function checkAndSkip() {
    if (!isEnabled()) return;
    if (!segments.length) return;
    const v = getVideo();
    if (!v) return;
    const t = v.currentTime;

    // 找到当前时间所在的片段（可能连续命中多个嵌套/相邻片段）
    let target = null;
    let targetCat = null;
    for (const seg of segments) {
      if (t >= seg.start && t < seg.end) {
        // 取结束最晚的那个（跳过最完整的范围），并记录类别
        if (!target || seg.end > target) {
          target = seg.end;
          targetCat = seg.category;
        }
      }
    }

    if (target !== null) {
      // 防抖：同一目标位置不重复跳过
      if (lastSkipped !== target) {
        lastSkipped = target;
        try {
          v.currentTime = target;
        } catch (e) {}
        // 关键：跳过片段后显式恢复播放，避免卡住
        try {
          const p = document.querySelector('#movie_player');
          if (p && typeof p.playVideo === 'function') { p.playVideo(); }
          else if (v.play) { v.play(); }
        } catch (e) {}
        showToast(`⏭ 已跳过 ${categoryName(targetCat)} 片段`);
      }
    } else {
      // 离开片段范围后，重置 lastSkipped，以便下次命中时能正常跳过
      if (lastSkipped !== null) {
        lastSkipped = null;
      }
    }
  }

  function categoryName(cat) {
    const names = {
      sponsor: '赞助', selfpromo: '自我推广', interaction: '订阅提醒',
      intro: '片头', outro: '片尾', preview: '预告', music_offtopic: '非音乐片段'
    };
    return names[cat] || cat;
  }

  function showToast(msg) {
    let t = document.getElementById('sb-toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'sb-toast';
      t.style.cssText = 'position:fixed;top:60px;left:50%;transform:translateX(-50%);background:rgba(0,0,0,0.8);color:#fff;padding:8px 16px;border-radius:20px;font-size:14px;z-index:99999;pointer-events:none;';
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.style.opacity = '1';
    setTimeout(() => { t.style.opacity = '0'; }, 2000);
  }

  function init() {
    // 监听视频切换（SPA 路由）
    const observer = new MutationObserver(() => {
      const newId = getVideoId();
      if (newId !== currentVideoId) {
        currentVideoId = newId;
        video = null;
        segments = [];
        lastSkipped = null;
        if (newId && isEnabled()) {
          fetchSegments(newId).then(segs => { segments = segs; });
        }
      }
    });
    observer.observe(document.body, { subtree: true, childList: true });

    // 初始加载
    currentVideoId = getVideoId();
    if (currentVideoId && isEnabled()) {
      fetchSegments(currentVideoId).then(segs => { segments = segs; });
    }

    // 每秒检查是否需要跳过
    setInterval(checkAndSkip, 500);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
