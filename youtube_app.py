#!/usr/bin/python3
# -*- coding: utf-8 -*-
"""
YouTube 桌面应用（WebKitGTK 套壳）
- 多账号独立 profile，登录态持久化（免二次登录）
- 完整 Web 功能：视频播放、直播、会员、评论等
- 多标签页浏览，导航栏 + 地址栏
- 跟随系统深色/浅色主题
"""

import os
import sys
import json
import shutil
import urllib.request
import urllib.parse

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import Gtk, Gdk, GLib, WebKit2

# ---------------- 常量 ----------------
APP_NAME = "YouTube"
APP_ID = "youtube-app"
HOME_URL = "https://www.youtube.com/"
DATA_DIR = os.path.expanduser("~/.local/share/youtube-app")
PROFILES_DIR = os.path.join(DATA_DIR, "profiles")
CONFIG_FILE = os.path.join(DATA_DIR, "config.json")
ADBLOCK_RULES = os.path.join(DATA_DIR, "adblock-rules.json")
ADBLOCK_JS = os.path.join(DATA_DIR, "adblock.js")
FULLSCREEN_JS = os.path.join(DATA_DIR, "fullscreen.js")
PLUGIN_UI_JS = os.path.join(DATA_DIR, "plugin-ui.js")
TRANSLATE_JS = os.path.join(DATA_DIR, "translate.js")
SPONSORBLOCK_JS = os.path.join(DATA_DIR, "sponsorblock.js")


def ensure_dirs():
    os.makedirs(PROFILES_DIR, exist_ok=True)


def load_config():
    if os.path.exists(CONFIG_FILE):
        try:
            with open(CONFIG_FILE, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass
    return {}


def save_config(cfg):
    with open(CONFIG_FILE, "w", encoding="utf-8") as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)


# ---------------- 翻译（Google 免费接口，多 client 自动降级） ----------------
def translate_text(text, target="zh-CN", source="auto"):
    """调用 Google 翻译非官方接口，返回翻译结果。失败返回原文本。

    稳定性优化：Google 免费接口偶发限流，这里用多个 client 参数自动降级重试。
    client 顺序：gtx -> dict-chrome-ex（两个端点独立限流，互为备份）。
    """
    # 按 target 映射 Google 语言代码
    tl = {"zh-CN": "zh-CN", "zh-TW": "zh-TW", "en": "en",
          "ja": "ja", "ko": "ko", "fr": "fr", "de": "de",
          "es": "es", "ru": "ru", "pt": "pt", "it": "it"}.get(target, target)
    clients = ["gtx", "dict-chrome-ex"]
    last_err = None
    for client in clients:
        try:
            url = "https://translate.googleapis.com/translate_a/single"
            params = urllib.parse.urlencode({
                "client": client,
                "sl": source,
                "tl": tl,
                "dt": "t",
                "q": text,
            })
            req = urllib.request.Request(
                url + "?" + params,
                headers={"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36"},
            )
            with urllib.request.urlopen(req, timeout=5) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            # 拼接所有翻译片段
            result = "".join(seg[0] for seg in data[0] if seg and seg[0])
            if result:
                return result
            last_err = "empty result"
        except Exception as e:
            last_err = str(e)
            continue
    # 所有 client 都失败，返回原文（不阻塞字幕显示）
    return text


# ---------------- WebView 包装（绑定独立 WebContext） ----------------
class BrowserTab:
    """一个标签页，绑定到某个账号的 WebContext"""

    def __init__(self, context, features=None):
        self.context = context
        self.features = features or {}
        self.webview = WebKit2.WebView.new_with_context(context)
        # 使用 WebView 自带的 UserContentManager（构造时已绑定）
        self.ucm = self.webview.get_user_content_manager()
        self.webview.set_hexpand(True)
        self.webview.set_vexpand(True)

        settings = self.webview.get_settings()
        settings.set_enable_developer_extras(True)
        # 完整桌面浏览器 UA，避免被 YouTube 识别为移动端/受限
        settings.set_user_agent(
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 "
            "(KHTML, like Gecko) Version/17.0 Safari/605.1.15"
        )
        # 关键：禁用 HTML5 全屏 API（WebKitGTK 2.54 在 Deepin 25 上全屏必崩，
        # WebFullScreenManagerProxy::enterFullScreen 触发断言 SIGABRT）。
        # 关闭后 requestFullscreen() 直接失败，不进入崩溃代码路径；
        # 全屏改由 fullscreen.js + GtkWindow.fullscreen() 原生实现。
        settings.set_enable_fullscreen(False)
        # 性能优化：按需硬件加速（Deepin 25 + Mesa 24.3 上强制 ALWAYS 会导致
        # Skia 合成器走 GPU 路径卡顿，ON_DEMAND 更稳定）
        settings.set_hardware_acceleration_policy(
            WebKit2.HardwareAccelerationPolicy.ON_DEMAND)

        # 注册消息处理器（翻译请求 + 批量翻译 + 设置同步 + 全屏请求）
        self.ucm.register_script_message_handler("translate")
        self.ucm.register_script_message_handler("batchtranslate")
        self.ucm.register_script_message_handler("settings")
        self.ucm.register_script_message_handler("fullscreen")

    def inject_scripts(self):
        """注入插件 UI / 翻译 / SponsorBlock / 广告拦截脚本"""
        # 全屏拦截脚本（最早注入，hook requestFullscreen 避免 WebKit 崩溃）
        if os.path.exists(FULLSCREEN_JS):
            with open(FULLSCREEN_JS, "r", encoding="utf-8") as f:
                src = f.read()
            self.ucm.add_script(WebKit2.UserScript.new(
                src,
                WebKit2.UserContentInjectedFrames.TOP_FRAME,
                WebKit2.UserScriptInjectionTime.START,
                ["*://*.youtube.com/*"],
            ))
        # 广告拦截脚本（最先注入，hook fetch/XHR/JSON.parse 需在页面脚本前执行）
        if os.path.exists(ADBLOCK_JS):
            with open(ADBLOCK_JS, "r", encoding="utf-8") as f:
                src = f.read()
            self.ucm.add_script(WebKit2.UserScript.new(
                src,
                WebKit2.UserContentInjectedFrames.TOP_FRAME,
                WebKit2.UserScriptInjectionTime.START,
                ["*://*.youtube.com/*"],
            ))
        # 插件 UI（最先注入，维护全局设置对象）
        if os.path.exists(PLUGIN_UI_JS):
            with open(PLUGIN_UI_JS, "r", encoding="utf-8") as f:
                src = f.read()
            self.ucm.add_script(WebKit2.UserScript.new(
                src,
                WebKit2.UserContentInjectedFrames.TOP_FRAME,
                WebKit2.UserScriptInjectionTime.END,
                ["*://*.youtube.com/*"],
            ))
        # 翻译脚本
        if os.path.exists(TRANSLATE_JS):
            with open(TRANSLATE_JS, "r", encoding="utf-8") as f:
                src = f.read()
            self.ucm.add_script(WebKit2.UserScript.new(
                src,
                WebKit2.UserContentInjectedFrames.TOP_FRAME,
                WebKit2.UserScriptInjectionTime.END,
                ["*://*.youtube.com/*"],
            ))
        # SponsorBlock 脚本
        if os.path.exists(SPONSORBLOCK_JS):
            with open(SPONSORBLOCK_JS, "r", encoding="utf-8") as f:
                src = f.read()
            self.ucm.add_script(WebKit2.UserScript.new(
                src,
                WebKit2.UserContentInjectedFrames.TOP_FRAME,
                WebKit2.UserScriptInjectionTime.END,
                ["*://*.youtube.com/*"],
            ))
        # 广告过滤（CSS 隐藏 + 请求拦截）
        if self.features.get("adblock", True):
            self._add_adblock()

    def _add_adblock(self):
        """加载 adblock 规则过滤器（异步编译 + 应用）"""
        if not os.path.exists(ADBLOCK_RULES):
            return
        try:
            with open(ADBLOCK_RULES, "r", encoding="utf-8") as f:
                rules = f.read()
        except Exception:
            return

        store = WebKit2.UserContentFilterStore.new(
            os.path.join(DATA_DIR, "filters"))
        src_bytes = GLib.Bytes.new(rules.encode("utf-8"))

        def on_loaded(store_, result, user_data):
            try:
                flt = store_.load_finish(result)
                self.ucm.add_filter(flt)
            except Exception:
                pass

        def on_saved(store_, result, user_data):
            try:
                store_.save_finish(result)
                store_.load("adblock", None, on_loaded, None)
            except Exception:
                pass

        # 保存（触发编译），成功后加载并应用
        store.save("adblock", src_bytes, None, on_saved, None)


# ---------------- 主窗口 ----------------
class YouTubeApp(Gtk.ApplicationWindow):
    def __init__(self, app):
        super().__init__(application=app, title=APP_NAME)
        self.set_default_size(1280, 800)
        self.set_icon_name("youtube-app")
        # 默认最大化启动
        self.maximize()
        # 绑定快捷键
        self.connect("key-press-event", self._on_key_press)
        # 同步全屏状态（如按 Esc 退出全屏）
        self.connect("window-state-event", self._on_window_state)

        self.config = load_config()
        # 全屏状态跟踪（绕开 WebKitGTK 2.54 HTML5 全屏崩溃）
        self._fullscreen_on = False
        self._was_maximized = True  # 启动时默认最大化
        # 账号列表，至少保证一个默认账号
        if "accounts" not in self.config or not self.config["accounts"]:
            self.config["accounts"] = ["默认"]
        self.active_account = self.config.get("active_account", self.config["accounts"][0])
        if self.active_account not in self.config["accounts"]:
            self.active_account = self.config["accounts"][0]
        # 功能开关（广告拦截/翻译/SponsorBlock）
        if "features" not in self.config:
            self.config["features"] = {
                "adblock": True,
                "translate": True,
                "sponsorblock": True,
            }
        self.features = self.config["features"]
        save_config(self.config)

        # 每个账号一个 WebContext（独立 profile → 独立登录态）
        self.contexts = {}  # account_name -> WebContext
        for acc in self.config["accounts"]:
            self.contexts[acc] = self._make_context(acc)

        self.tabs = []          # BrowserTab 列表
        self.current_tab = None

        self._build_ui()
        self._new_tab(HOME_URL)
        self._refresh_account_menu()

    # ---------- WebContext ----------
    def _make_context(self, account):
        profile_dir = os.path.join(PROFILES_DIR, _safe_name(account))
        os.makedirs(profile_dir, exist_ok=True)
        # 独立 WebsiteDataManager：localStorage/IndexedDB 等落到该账号目录
        data_manager = WebKit2.WebsiteDataManager(
            base_data_directory=os.path.join(profile_dir, "data"),
            base_cache_directory=os.path.join(profile_dir, "cache"),
        )
        ctx = WebKit2.WebContext.new_with_website_data_manager(data_manager)
        ctx.set_favicon_database_directory(os.path.join(profile_dir, "favicons"))
        # 关键：cookie 需要单独指定持久化文件（否则登录态不保存）
        cookie_manager = ctx.get_cookie_manager()
        cookie_manager.set_persistent_storage(
            os.path.join(profile_dir, "cookies.sqlite"),
            WebKit2.CookiePersistentStorage.SQLITE,
        )
        # 接受所有 cookie（含第三方，Google 登录依赖）
        cookie_manager.set_accept_policy(WebKit2.CookieAcceptPolicy.ALWAYS)
        return ctx

    # ---------- UI ----------
    def _build_ui(self):
        # 顶部工具栏
        header = Gtk.HeaderBar()
        header.set_show_close_button(True)
        header.set_has_subtitle(False)
        self.set_titlebar(header)
        self.header = header

        # 账号切换按钮（下拉）
        self.account_btn = Gtk.MenuButton()
        self.account_btn.set_image(Gtk.Image.new_from_icon_name(
            "avatar-default-symbolic", Gtk.IconSize.BUTTON))
        self.account_menu = Gtk.Menu()
        self.account_btn.set_popup(self.account_menu)
        header.pack_start(self.account_btn)

        # 后退
        back_btn = Gtk.Button.new_from_icon_name(
            "go-previous-symbolic", Gtk.IconSize.BUTTON)
        back_btn.connect("clicked", lambda w: self._current_webview().go_back())
        header.pack_start(back_btn)

        # 前进
        fwd_btn = Gtk.Button.new_from_icon_name(
            "go-next-symbolic", Gtk.IconSize.BUTTON)
        fwd_btn.connect("clicked", lambda w: self._current_webview().go_forward())
        header.pack_start(fwd_btn)

        # 刷新
        refresh_btn = Gtk.Button.new_from_icon_name(
            "view-refresh-symbolic", Gtk.IconSize.BUTTON)
        refresh_btn.connect("clicked", lambda w: self._current_webview().reload())
        header.pack_start(refresh_btn)

        # 主页
        home_btn = Gtk.Button.new_from_icon_name(
            "go-home-symbolic", Gtk.IconSize.BUTTON)
        home_btn.connect("clicked", lambda w: self._current_webview().load_uri(HOME_URL))
        header.pack_start(home_btn)

        # 功能开关菜单（广告拦截/翻译/SponsorBlock）
        self.feature_btn = Gtk.MenuButton()
        self.feature_btn.set_image(Gtk.Image.new_from_icon_name(
            "preferences-system-symbolic", Gtk.IconSize.BUTTON))
        self.feature_btn.set_tooltip_text("功能开关")
        self.feature_menu = Gtk.Menu()
        self.feature_btn.set_popup(self.feature_menu)
        header.pack_end(self.feature_btn)
        self._build_feature_menu()

        # 地址栏（隐藏，仅作内部状态同步用）
        self.url_entry = Gtk.Entry()
        self.url_entry.set_placeholder_text("输入网址或搜索…")
        self.url_entry.connect("activate", self._on_url_activate)

        # 标签页栏（单页浏览，隐藏标签栏）
        self.notebook = Gtk.Notebook()
        self.notebook.set_scrollable(True)
        self.notebook.set_show_tabs(False)
        self.notebook.set_show_border(False)
        self.notebook.connect("switch-page", self._on_tab_switch)
        self.notebook.connect("page-added", self._on_tab_added)
        self.notebook.connect("page-removed", self._on_tab_removed)
        self.add(self.notebook)

        self.show_all()

    # ---------- 功能开关 ----------
    def _build_feature_menu(self):
        for c in self.feature_menu.get_children():
            self.feature_menu.remove(c)

        def add_feature(key, label, desc):
            item = Gtk.CheckMenuItem(label=label)
            item.set_active(self.features.get(key, True))
            item.set_tooltip_text(desc)
            item.connect("toggled", self._on_feature_toggled, key)
            self.feature_menu.append(item)

        add_feature("adblock", "广告拦截", "拦截 YouTube 视频/横幅广告")
        add_feature("translate", "字幕/评论翻译", "自动翻译字幕、评论、直播聊天为中文")
        add_feature("sponsorblock", "跳过赞助片段", "自动跳过赞助、订阅提醒等片段")

        sep = Gtk.SeparatorMenuItem()
        self.feature_menu.append(sep)
        reload_item = Gtk.MenuItem(label="重新加载页面以应用更改")
        reload_item.connect("activate", lambda w: self._current_webview().reload())
        self.feature_menu.append(reload_item)

        diag_item = Gtk.MenuItem(label="诊断播放器（调试）")
        diag_item.connect("activate", lambda w: self._diagnose_player())
        self.feature_menu.append(diag_item)

        self.feature_menu.show_all()

    def _on_feature_toggled(self, item, key):
        self.features[key] = item.get_active()
        self.config["features"] = self.features
        save_config(self.config)
        # 提示需要刷新
        self._info("「%s」已%s。\n请点击菜单中的「重新加载页面」或按 Ctrl+R 应用更改。"
                   % (self._feature_name(key), "开启" if item.get_active() else "关闭"))

    def _feature_name(self, key):
        return {"adblock": "广告拦截", "translate": "字幕/评论翻译",
                "sponsorblock": "跳过赞助片段"}.get(key, key)

    # ---------- 账号 ----------
    def _refresh_account_menu(self):
        for c in self.account_menu.get_children():
            self.account_menu.remove(c)

        for acc in self.config["accounts"]:
            item = Gtk.CheckMenuItem(label=acc)
            if acc == self.active_account:
                item.set_active(True)
            item.connect("activate", self._on_account_selected, acc)
            self.account_menu.append(item)

        sep = Gtk.SeparatorMenuItem()
        self.account_menu.append(sep)

        add_item = Gtk.MenuItem(label="＋ 新建账号…")
        add_item.connect("activate", self._on_add_account)
        self.account_menu.append(add_item)

        rename_item = Gtk.MenuItem(label="重命名当前账号…")
        rename_item.connect("activate", self._on_rename_account)
        self.account_menu.append(rename_item)

        del_item = Gtk.MenuItem(label="删除当前账号…")
        del_item.connect("activate", self._on_delete_account)
        self.account_menu.append(del_item)

        self.account_menu.show_all()

    def _on_account_selected(self, item, account):
        if account == self.active_account:
            return
        self.active_account = account
        self.config["active_account"] = account
        save_config(self.config)
        # 所有标签重新绑定到新账号的 context（保留当前 URL）
        for tab in self.tabs:
            uri = tab.webview.get_uri()
            if not uri or uri == "about:blank":
                uri = HOME_URL
            self._rebind_tab(tab, account, uri)
        self._refresh_account_menu()

    def _rebind_tab(self, tab, account, uri):
        """把标签页的 webview 换绑到指定账号的 context"""
        idx = self.tabs.index(tab)
        parent = tab.webview.get_parent()
        self.notebook.remove_page(idx)
        new_tab = BrowserTab(self.contexts[account], self.features)
        self.tabs[idx] = new_tab
        label = Gtk.Label(label="加载中…")
        self.notebook.insert_page(new_tab.webview, label, idx)
        self.notebook.set_current_page(idx)
        self._connect_webview(new_tab)
        new_tab.inject_scripts()
        new_tab.webview.load_uri(uri)

    def _on_add_account(self, item):
        dialog = Gtk.Dialog(title="新建账号", parent=self, flags=0)
        dialog.add_buttons(Gtk.STOCK_CANCEL, Gtk.ResponseType.CANCEL,
                           Gtk.STOCK_OK, Gtk.ResponseType.OK)
        entry = Gtk.Entry()
        entry.set_placeholder_text("账号名称，如：工作 / 个人 / 备用")
        entry.set_activates_default(True)
        box = dialog.get_content_area()
        box.add(Gtk.Label(label="请输入新账号名称："))
        box.add(entry)
        box.show_all()
        if dialog.run() == Gtk.ResponseType.OK:
            name = entry.get_text().strip()
            if name and name not in self.config["accounts"]:
                self.config["accounts"].append(name)
                self.contexts[name] = self._make_context(name)
                self.active_account = name
                self.config["active_account"] = name
                save_config(self.config)
                self._refresh_account_menu()
                # 新开一个绑定该账号的标签
                self._new_tab(HOME_URL)
        dialog.destroy()

    def _on_rename_account(self, item):
        dialog = Gtk.Dialog(title="重命名账号", parent=self, flags=0)
        dialog.add_buttons(Gtk.STOCK_CANCEL, Gtk.ResponseType.CANCEL,
                           Gtk.STOCK_OK, Gtk.ResponseType.OK)
        entry = Gtk.Entry()
        entry.set_text(self.active_account)
        entry.set_activates_default(True)
        box = dialog.get_content_area()
        box.add(Gtk.Label(label="新的账号名称："))
        box.add(entry)
        box.show_all()
        if dialog.run() == Gtk.ResponseType.OK:
            new_name = entry.get_text().strip()
            if new_name and new_name != self.active_account and new_name not in self.config["accounts"]:
                # 重命名：迁移 profile 目录，保留登录态
                old_dir = os.path.join(PROFILES_DIR, _safe_name(self.active_account))
                new_dir = os.path.join(PROFILES_DIR, _safe_name(new_name))
                if os.path.exists(old_dir):
                    if os.path.exists(new_dir):
                        shutil.rmtree(new_dir)
                    shutil.move(old_dir, new_dir)
                self.config["accounts"][self.config["accounts"].index(self.active_account)] = new_name
                self.contexts[new_name] = self.contexts.pop(self.active_account)
                self.active_account = new_name
                self.config["active_account"] = new_name
                save_config(self.config)
                self._refresh_account_menu()
        dialog.destroy()

    def _on_delete_account(self, item):
        if len(self.config["accounts"]) <= 1:
            self._info("至少保留一个账号。")
            return
        dialog = Gtk.MessageDialog(
            transient_for=self, flags=0, message_type=Gtk.MessageType.WARNING,
            buttons=Gtk.ButtonsType.OK_CANCEL,
            text="确定删除账号「%s」？" % self.active_account)
        dialog.format_secondary_text("该账号的登录态和缓存将被清除，无法恢复。")
        resp = dialog.run()
        dialog.destroy()
        if resp == Gtk.ResponseType.OK:
            prof_dir = os.path.join(PROFILES_DIR, _safe_name(self.active_account))
            if os.path.exists(prof_dir):
                shutil.rmtree(prof_dir)
            self.config["accounts"].remove(self.active_account)
            del self.contexts[self.active_account]
            self.active_account = self.config["accounts"][0]
            self.config["active_account"] = self.active_account
            save_config(self.config)
            # 所有标签换绑到剩余账号
            for tab in list(self.tabs):
                self._rebind_tab(tab, self.active_account, HOME_URL)
            self._refresh_account_menu()

    # ---------- 标签页 ----------
    def _new_tab(self, uri):
        tab = BrowserTab(self.contexts[self.active_account], self.features)
        self.tabs.append(tab)
        label = Gtk.Label(label="加载中…")
        page_idx = self.notebook.append_page(tab.webview, label)
        self.notebook.set_current_page(page_idx)
        self.notebook.set_tab_reorderable(tab.webview, True)
        self.notebook.show_all()
        self._connect_webview(tab)
        tab.inject_scripts()
        tab.webview.load_uri(uri)

    def _connect_webview(self, tab):
        wv = tab.webview
        wv.connect("load-changed", self._on_load_changed, tab)
        wv.connect("load-failed", self._on_load_failed, tab)
        wv.connect("notify::title", self._on_title_changed, tab)
        wv.connect("notify::estimated-load-progress", self._on_progress, tab)
        wv.connect("notify::uri", self._on_uri_changed, tab)
        wv.connect("create", self._on_create)
        # 翻译消息处理（网页 JS → Python → 翻译 → 回传）
        tab.ucm.connect("script-message-received::translate", self._on_translate_request, tab)
        # 批量翻译消息处理（字幕轨道预取）
        tab.ucm.connect("script-message-received::batchtranslate", self._on_batch_translate_request, tab)
        # 设置同步消息（网页面板设置 → Python 持久化）
        tab.ucm.connect("script-message-received::settings", self._on_settings_request, tab)
        # 全屏请求消息（网页全屏按钮 → Python 原生全屏）
        tab.ucm.connect("script-message-received::fullscreen", self._on_fullscreen_request, tab)

    def _on_tab_switch(self, notebook, page, page_num):
        if self.tabs and 0 <= page_num < len(self.tabs):
            self.current_tab = self.tabs[page_num]
            self._sync_ui()

    def _on_tab_added(self, notebook, child, page_num):
        pass

    def _on_tab_removed(self, notebook, child, page_num):
        if page_num < len(self.tabs):
            del self.tabs[page_num]

    def _current_webview(self):
        if self.current_tab:
            return self.current_tab.webview
        return None

    def _sync_ui(self):
        wv = self._current_webview()
        if not wv:
            return
        self.url_entry.set_text(wv.get_uri() or "")

    def _on_create(self, webview, navigation_action):
        """拦截 target=_blank 链接，在当前页面跳转（单页浏览模式）"""
        # 返回 None 表示不创建新窗口，由 WebKit 在当前 webview 处理
        # 注意：不能返回 self 并手动 load_uri，否则触发 WindowFeatures 断言崩溃
        uri = navigation_action.get_request().get_uri()
        if uri:
            # 延迟到主循环执行，避免重入
            GLib.idle_add(lambda: webview.load_uri(uri))
        return None

    def _on_load_changed(self, webview, load_event, tab):
        if load_event == WebKit2.LoadEvent.COMMITTED:
            self._sync_ui()
        elif load_event == WebKit2.LoadEvent.FINISHED:
            # 页面加载完成后，延迟 5 秒自动诊断播放器结构（调试用）
            GLib.timeout_add(5000, self._auto_diagnose, webview)

    def _auto_diagnose(self, webview):
        self._diagnose_player_on(webview)
        return False

    def _diagnose_player_on(self, webview):
        """在指定 webview 上诊断播放器结构"""
        script = """
        (function(){
          var out = [];
          out.push('== DOM ==');
          out.push('movie_player=' + !!document.querySelector('#movie_player'));
          out.push('html5-video-player=' + !!document.querySelector('.html5-video-player'));
          out.push('ytp-right-controls(直接)=' + !!document.querySelector('.ytp-right-controls'));
          var p = document.querySelector('ytd-player') || document.querySelector('#movie_player') || document.querySelector('.html5-video-player');
          if (p) {
            out.push('根节点=' + p.tagName + '#' + p.id);
            out.push('根节点shadowRoot=' + !!p.shadowRoot);
            if (p.shadowRoot) {
              out.push('shadow内right-controls=' + !!p.shadowRoot.querySelector('.ytp-right-controls'));
              out.push('shadow内fullscreen-button=' + !!p.shadowRoot.querySelector('.ytp-fullscreen-button'));
            }
          }
          out.push('== 播放器API ==');
          var mp = document.querySelector('#movie_player');
          if (mp) {
            out.push('getFullscreenButton=' + (typeof mp.getFullscreenButton));
            out.push('getPlayerState=' + (typeof mp.getPlayerState));
            out.push('toggleFullscreen=' + (typeof mp.toggleFullscreen));
          }
          out.push('== 视频 ==');
          var vids = document.querySelectorAll('video');
          out.push('video元素总数=' + vids.length);
          for (var i=0; i<vids.length; i++) {
            var v = vids[i];
            var r = v.getBoundingClientRect();
            out.push('  video['+i+'] 尺寸=' + v.videoWidth + 'x' + v.videoHeight
              + ' readyState=' + v.readyState
              + ' paused=' + v.paused
              + ' rect=' + Math.round(r.width) + 'x' + Math.round(r.height)
              + ' class=' + (v.className||''));
          }
          out.push('== 全屏 ==');
          out.push('document.fullscreenElement=' + (document.fullscreenElement ? document.fullscreenElement.tagName : 'null'));
          // 字幕诊断（探查真实 DOM 层级）
          out.push('== 字幕诊断 ==');
          var segs = document.querySelectorAll('.ytp-caption-segment');
          out.push('字幕段数量=' + segs.length);
          var translatedCount = 0;
          for (var si=0; si<segs.length; si++) {
            var s = segs[si];
            if (s.getAttribute('data-yt-translated') === '1') translatedCount++;
            if (si < 5) {
              out.push('  seg['+si+'] text="' + s.textContent.slice(0,40).replace(/\\n/g,'|')
                + '" span子节点=' + s.querySelectorAll('span').length
                + ' 可见=' + (s.getClientRects().length>0)
                + ' translated=' + (s.getAttribute('data-yt-translated')==='1'));
            }
          }
          out.push('已翻译段数=' + translatedCount + '/' + segs.length);
          // 字幕窗口层级
          var win = document.querySelector('.ytp-caption-window-container') || document.querySelector('.caption-window');
          if (win) {
            out.push('字幕窗口存在, display=' + window.getComputedStyle(win).display);
            var cw = win.querySelector('.caption-window') || win;
            var visSegs = cw.querySelectorAll('.ytp-caption-segment');
            var visText = '';
            for (var vi=0; vi<visSegs.length; vi++) {
              var r = visSegs[vi].getClientRects();
              if (r.length>0) visText += visSegs[vi].textContent;
            }
            out.push('可见字幕段=' + (function(){var n=0; for(var x=0;x<visSegs.length;x++){if(visSegs[x].getClientRects().length>0)n++;} return n;})());
            out.push('可见字幕合并文本="' + visText.slice(0,80) + '"');
          } else {
            out.push('字幕窗口不存在');
          }
          if (window.__ytPluginSettings !== undefined) {
            out.push('translate开关=' + (window.__ytPluginSettings.translate !== false ? '开' : '关'));
          }
          return out.join('\\n');
        })();
        """
        try:
            # 用 evaluate_javascript（4.1 推荐 API，替代 deprecated 的 run_javascript）
            webview.evaluate_javascript(script, len(script.encode("utf-8")),
                                        None, None, None, self._on_diag_result, None)
        except Exception as e:
            print(f"[diagnose] 调用失败: {e}", flush=True)

    def _on_load_failed(self, webview, load_event, failing_uri, error, tab):
        """加载失败（如 "Operation was cancelled"）时自动重试，避免卡白屏"""
        if failing_uri and failing_uri.startswith("http"):
            GLib.timeout_add(1500, self._retry_load, webview, failing_uri)

    def _retry_load(self, webview, uri):
        try:
            if webview.get_uri() == uri:
                webview.reload()
        except Exception:
            pass
        return False  # 只执行一次

    # ---------- 原生全屏（绕开 WebKitGTK 2.54 HTML5 全屏崩溃 bug） ----------
    def _on_fullscreen_request(self, ucm, js_result, tab):
        """网页请求全屏/退出全屏 → 用 GtkWindow.fullscreen/unfullscreen 代替"""
        win = self.get_window()
        try:
            raw = js_result.get_js_value().to_string()
        except Exception:
            raw = "toggle"
        # 解析 "action@source" 格式
        source = "unknown"
        if "@" in raw:
            action, source = raw.split("@", 1)
        else:
            action = raw
        # 诊断消息（fullscreen.js 里的 theater 模式检测结果），直接打印不执行全屏
        if action == "diag":
            print(f"[fullscreen-diag] {source}", flush=True)
            return
        import time
        print(f"[fullscreen] {time.strftime('%H:%M:%S')}.{int(time.time()*1000)%1000:03d} action={action}, source={source}, realized={bool(win)}", flush=True)
        # 延迟到主循环空闲时执行，确保窗口状态稳定
        GLib.idle_add(self._do_fullscreen, action)

    def _do_fullscreen(self, action):
        win = self.get_window()
        if not win:
            return False

        if action == "enter":
            if not self._fullscreen_on:
                self._enter_fullscreen(win)
        elif action == "exit":
            if self._fullscreen_on:
                self._exit_fullscreen()
        else:  # toggle
            if self._fullscreen_on:
                self._exit_fullscreen()
            else:
                self._enter_fullscreen(win)
        # 诊断：打印执行后的窗口状态
        GLib.timeout_add(500, self._print_fs_state)
        return False

    def _enter_fullscreen(self, win):
        """进入全屏：直接 fullscreen()，不做 unmaximize 中间过渡（避免闪烁）"""
        self._was_maximized = bool(win.get_state() & Gdk.WindowState.MAXIMIZED)
        self._fullscreen_on = True
        # 直接全屏：GTK 支持从最大化状态直接切到全屏，无需先 unmaximize
        # （之前 unmaximize → 200ms → fullscreen 会导致窗口先缩小再放大，闪多次）
        self.fullscreen()

    def _exit_fullscreen(self):
        """退出全屏：直接 unfullscreen()，若启动时是最大化则一步切回最大化"""
        self._fullscreen_on = False
        if self._was_maximized:
            # 从全屏直接切到最大化（GtkWindow 支持，一步到位不闪烁）
            self.unfullscreen()
            GLib.timeout_add(50, self._maximize_after_unfullscreen)
        else:
            self.unfullscreen()

    def _maximize_after_unfullscreen(self):
        self.maximize()
        return False

    def _on_window_state(self, widget, event):
        """窗口状态变化时同步全屏跟踪变量（如按 Esc 退出全屏）"""
        if event.changed_mask & Gdk.WindowState.FULLSCREEN:
            is_fs = bool(event.new_window_state & Gdk.WindowState.FULLSCREEN)
            if is_fs != self._fullscreen_on:
                self._fullscreen_on = is_fs
        return False

    def _print_fs_state(self):
        win = self.get_window()
        if win:
            state = win.get_state()
            print(f"[fullscreen] 执行后状态: fullscreen={bool(state & Gdk.WindowState.FULLSCREEN)}, "
                  f"maximized={bool(state & Gdk.WindowState.MAXIMIZED)}, tracked={self._fullscreen_on}", flush=True)
        return False

    # ---------- 消息处理 ----------
    def _on_translate_request(self, ucm, js_result, tab):
        """网页 JS 请求翻译：后台线程执行，完成后回传结果给网页"""
        raw = js_result.get_js_value().to_string()
        text = raw
        target = "zh-CN"
        # 兼容 JSON 格式（含 target）与纯文本格式
        try:
            data = json.loads(raw)
            if isinstance(data, dict):
                text = data.get("text", raw)
                target = data.get("target", "zh-CN")
        except Exception:
            pass

        def worker():
            translated = translate_text(text, target=target)
            GLib.idle_add(self._send_translate_result, tab, text, translated)

        import threading
        threading.Thread(target=worker, daemon=True).start()

    def _on_batch_translate_request(self, ucm, js_result, tab):
        """网页 JS 批量翻译字幕（字幕轨道预取）：一次翻译多段，一次回传"""
        raw = js_result.get_js_value().to_string()
        try:
            data = json.loads(raw)
        except Exception as e:
            print(f"[batchtranslate] JSON解析失败: {e}", flush=True)
            return
        texts = data.get("texts", []) if isinstance(data, dict) else []
        target = data.get("target", "zh-CN") if isinstance(data, dict) else "zh-CN"
        if not texts:
            return
        # 去重 + 过滤空文本
        unique = []
        seen = set()
        for t in texts:
            t = (t or "").strip()
            if t and t not in seen:
                seen.add(t)
                unique.append(t)
        print(f"[batchtranslate] 收到 {len(texts)} 段，去重后 {len(unique)} 段，target={target}", flush=True)

        def worker():
            results = {}
            for t in unique:
                results[t] = translate_text(t, target=target)
            print(f"[batchtranslate] 翻译完成 {len(results)} 段", flush=True)
            GLib.idle_add(self._send_batch_translate_result, tab, results)

        import threading
        threading.Thread(target=worker, daemon=True).start()

    def _send_batch_translate_result(self, tab, results):
        """批量翻译结果回传：调用 JS 的 window.__onBatchTranslateResult"""
        try:
            wv = tab.webview
            script = "window.__onBatchTranslateResult && window.__onBatchTranslateResult(%s);" % json.dumps(results)
            wv.evaluate_javascript(script, len(script.encode("utf-8")), None, None, None, None, None)
        except Exception:
            pass
        return False

    def _on_settings_request(self, ucm, js_result, tab):
        """网页设置面板同步设置到 Python，持久化到 config"""
        raw = js_result.get_js_value().to_string()
        try:
            data = json.loads(raw)
            # 映射到 config 的 features
            if isinstance(data, dict):
                self.features["adblock"] = data.get("adblock", self.features.get("adblock", True))
                self.features["translate"] = data.get("translate", self.features.get("translate", True))
                self.features["sponsorblock"] = data.get("sponsorblock", self.features.get("sponsorblock", True))
                # 保存翻译目标语言和字号等额外设置
                self.config["plugin_settings"] = data
                self.config["features"] = self.features
                save_config(self.config)
        except Exception:
            pass

    def _send_translate_result(self, tab, original, translated):
        try:
            wv = tab.webview
            script = (
                "window.__onTranslateResult && window.__onTranslateResult(%s, %s);"
                % (json.dumps(original), json.dumps(translated))
            )
            wv.evaluate_javascript(script, len(script.encode("utf-8")), None, None, None, None, None)
        except Exception:
            pass
        return False  # 移除 idle source

    def _on_title_changed(self, webview, pspec, tab):
        # 标签栏已隐藏、标题不显示，此处无需更新 UI
        pass

    def _on_progress(self, webview, pspec, tab):
        p = webview.get_estimated_load_progress()
        self.url_entry.set_progress_fraction(p)

    def _on_uri_changed(self, webview, pspec, tab):
        self._sync_ui()

    def _on_url_activate(self, entry):
        text = entry.get_text().strip()
        if not text:
            return
        wv = self._current_webview()
        if not wv:
            return
        # 简单判断是 URL 还是搜索词
        if " " in text or ("." not in text and "localhost" not in text):
            uri = "https://www.youtube.com/results?search_query=" + _urlencode(text)
        elif text.startswith(("http://", "https://")):
            uri = text
        else:
            uri = "https://" + text
        wv.load_uri(uri)

    # ---------- 快捷键 ----------
    def _on_key_press(self, widget, event):
        key = Gdk.keyval_name(event.keyval)
        ctrl = event.state & Gdk.ModifierType.CONTROL_MASK

        # F11 全屏切换（不依赖 ctrl）
        if key == "F11":
            self._do_fullscreen("toggle")
            return True

        if not ctrl:
            return False
        if key == "t":
            # 单页模式：Ctrl+T 回到首页
            self._current_webview().load_uri(HOME_URL)
            return True
        elif key == "w":
            self._close_current_tab()
            return True
        elif key == "l":
            self.url_entry.grab_focus()
            return True
        elif key == "r":
            self._current_webview().reload()
            return True
        elif key == "Left":
            self._current_webview().go_back()
            return True
        elif key == "Right":
            self._current_webview().go_forward()
            return True
        elif key == "d":  # Ctrl+Shift+D 诊断：打印播放器 shadow DOM 结构
            self._diagnose_player()
            return True
        return False

    def _diagnose_player(self):
        """诊断：查询播放器 shadow DOM 结构 + 全屏 API + 视频状态"""
        wv = self._current_webview()
        if wv:
            self._diagnose_player_on(wv)

    def _on_diag_result(self, webview, result, user_data):
        try:
            # evaluate_javascript 的返回值需用 evaluate_javascript_finish 读取
            val = webview.evaluate_javascript_finish(result)
            if val.is_string():
                text = val.to_string()
            else:
                text = val.to_json(0)
            print("=== 播放器诊断 ===", flush=True)
            print(text, flush=True)
            print("=== 诊断结束 ===", flush=True)
        except Exception as e:
            print(f"[diagnose] 读取失败: {e}", flush=True)

    def _close_current_tab(self):
        n = self.notebook.get_n_pages()
        if n > 0:
            self.notebook.remove_page(self.notebook.get_current_page())
        if self.notebook.get_n_pages() == 0:
            self.close()

    def _info(self, text):
        d = Gtk.MessageDialog(transient_for=self, flags=0,
                              message_type=Gtk.MessageType.INFO,
                              buttons=Gtk.ButtonsType.OK, text=text)
        d.run()
        d.destroy()


def _safe_name(s):
    import re
    s = re.sub(r"[^\w\u4e00-\u9fff-]", "_", s)
    return s or "default"


def _urlencode(s):
    from urllib.parse import quote_plus
    return quote_plus(s)


class Application(Gtk.Application):
    def __init__(self):
        super().__init__(application_id="local." + APP_ID,
                         flags=Gio.ApplicationFlags.HANDLES_OPEN)
        self.window = None

    def do_activate(self):
        if not self.window:
            self.window = YouTubeApp(self)
        self.window.present()

    def do_startup(self):
        Gtk.Application.do_startup(self)
        ensure_dirs()


if __name__ == "__main__":
    from gi.repository import Gio
    app = Application()
    app.run(sys.argv)
