// Copyright (c) 2026 anonysec
// SPDX-License-Identifier: MIT

        (function () {
            // --- 1. STATUS BADGE HYDRATION ---
            // The template renders Active/Inactive text server-side; swap in
            // the dot + localized span that updateUI expects.
            function hydrateStatus() {
                const statusWrapper = document.getElementById('template-status-wrapper');
                const statusBadge = document.getElementById('status-display');
                if (!statusWrapper || !statusBadge) return;
                if (statusWrapper.querySelector('.active-text') !== null) {
                    statusBadge.classList.add('active');
                    statusBadge.innerHTML = `<span class="status-dot"></span><span id="status-text">Active</span>`;
                } else if (statusWrapper.querySelector('.inactive-text') !== null) {
                    statusBadge.classList.add('inactive');
                    statusBadge.innerHTML = `<span class="status-dot"></span><span id="status-text">Inactive</span>`;
                }
            }

            // --- 2. LANGUAGE DATA ---
            const langData = {
                fa: {
                    title: "اتصال شما",
                    brandSub: "دسترسی امن",
                    username: "نام کاربری",
                    totalTraffic: "ترافیک کل",
                    expiry: "انقضا",
                    daysLeft: "روز باقی‌مانده",
                    usage: "مصرف داده",
                    active: "فعال",
                    inactive: "غیرفعال",
                    links: "دانلود کانفیگ",
                    noLinks: "در حال حاضر کانفیگی موجود نیست. لطفاً با پشتیبانی تماس بگیرید.",
                    howtoTitle: "نحوه اتصال:",
                    howtoBody: "یک کانفیگ را دانلود کنید، در اپلیکیشن OpenVPN باز کرده و روی اتصال بزنید. اپلیکیشن را از دکمه پایین بگیرید.",
                    client: "دریافت اپلیکیشن OpenVPN",
                    footer: "این کانفیگ شخصی OpenVPN شماست. آن را محرمانه نگه دارید — هر کسی با این فایل می‌تواند از اتصال شما استفاده کند.",
                    nodeSub: "OpenVPN · .ovpn",
                    dir: "rtl",
                    themeLight: "روشن", themeDark: "تاریک", themeSystem: "سیستم"
                },
                en: {
                    title: "Your Connection",
                    brandSub: "Secure Access",
                    username: "Username",
                    totalTraffic: "Total Traffic",
                    expiry: "Expires",
                    daysLeft: "Days Left",
                    usage: "Data Usage",
                    active: "Active",
                    inactive: "Inactive",
                    links: "Download Your Config",
                    noLinks: "No configs are available right now. Please contact support.",
                    howtoTitle: "How to connect:",
                    howtoBody: "Download a config below, open it in the OpenVPN app, and tap connect. Need the app? Use the button at the bottom.",
                    client: "Get the OpenVPN App",
                    footer: "This is your personal OpenVPN config. Keep it private — anyone with this file can use your connection.",
                    nodeSub: "OpenVPN · .ovpn",
                    dir: "ltr",
                    themeLight: "Light", themeDark: "Dark", themeSystem: "System"
                },
                ru: {
                    title: "Ваше подключение",
                    brandSub: "Безопасный доступ",
                    username: "Имя пользователя",
                    totalTraffic: "Всего трафика",
                    expiry: "Истекает",
                    daysLeft: "Осталось дней",
                    usage: "Использовано",
                    active: "Активен",
                    inactive: "Неактивен",
                    links: "Скачать конфиг",
                    noLinks: "Конфигурации пока недоступны. Свяжитесь с поддержкой.",
                    howtoTitle: "Как подключиться:",
                    howtoBody: "Скачайте конфиг ниже, откройте его в приложении OpenVPN и нажмите «Подключить». Приложение — кнопкой внизу.",
                    client: "Скачать OpenVPN",
                    footer: "Это ваш личный конфиг OpenVPN. Храните его в тайне — любой с этим файлом сможет использовать ваше подключение.",
                    nodeSub: "OpenVPN · .ovpn",
                    dir: "ltr",
                    themeLight: "Светлая", themeDark: "Тёмная", themeSystem: "Системная"
                },
                zh: {
                    title: "您的连接",
                    brandSub: "安全访问",
                    username: "用户名",
                    totalTraffic: "总流量",
                    expiry: "到期",
                    daysLeft: "剩余天数",
                    usage: "流量使用",
                    active: "有效",
                    inactive: "无效",
                    links: "下载配置",
                    noLinks: "暂时没有可用配置，请联系客服。",
                    howtoTitle: "如何连接：",
                    howtoBody: "下载下面的配置，用 OpenVPN 客户端打开并点击连接。需要客户端？用底部按钮获取。",
                    client: "获取 OpenVPN 客户端",
                    footer: "这是您的个人 OpenVPN 配置。请妥善保管——任何拥有此文件的人都能使用您的连接。",
                    nodeSub: "OpenVPN · .ovpn",
                    dir: "ltr",
                    themeLight: "浅色", themeDark: "深色", themeSystem: "系统"
                }
            };

            // --- 3. THEME ICONS ---
            const icons = {
                light: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z" />',
                dark: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z" />',
                system: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />'
            };

            // --- 3b. STORAGE + LANGUAGE DETECTION ---
            function lsGet(key) {
                try { return localStorage.getItem(key); } catch { return null; }
            }
            function lsSet(key, value) {
                try { localStorage.setItem(key, value); } catch { /* preference only: never break the page */ }
            }
            function detectLang() {
                const nav = (navigator.language || '').toLowerCase();
                if (nav.startsWith('fa')) return 'fa';
                if (nav.startsWith('ru')) return 'ru';
                if (nav.startsWith('zh')) return 'zh';
                return 'en';
            }
            function currentLang() {
                return lsGet('sub_lang') || detectLang();
            }
            function currentTheme() {
                return lsGet('sub_theme') || 'system';
            }

            // --- 4. CORE UI FUNCTIONS ---
            function updateUI(lang, themePref) {
                const dict = langData[lang] || langData.en;
                const setText = (id, value) => {
                    const el = document.getElementById(id);
                    if (el) el.textContent = value;
                };

                setText('title', dict.title);
                setText('brand-sub', dict.brandSub);
                setText('username-label', dict.username);
                setText('total-traffic-label', dict.totalTraffic);
                setText('expiry-label', dict.expiry);
                setText('days-left-label', dict.daysLeft);
                setText('usage-label', dict.usage);
                setText('links-label', dict.links);
                setText('no-links-text', dict.noLinks);
                setText('howto-title', dict.howtoTitle);
                setText('howto-body', dict.howtoBody);
                setText('client-text', dict.client);
                setText('footer-note', dict.footer);
                // node subtitle on each card
                document.querySelectorAll('.node-sub').forEach(el => el.textContent = dict.nodeSub);

                const themeItems = document.querySelectorAll('#theme-dropdown .dropdown-item');
                themeItems.forEach(item => {
                    const t = item.dataset.theme;
                    const label = t === 'light' ? dict.themeLight : (t === 'dark' ? dict.themeDark : dict.themeSystem);
                    item.childNodes.forEach(n => {
                        if (n.nodeType === 3 && n.textContent.trim().length > 0) n.textContent = " " + label;
                    });
                });

                const statusText = document.getElementById('status-text');
                if (statusText) {
                    const isActive = document.getElementById('status-display').classList.contains('active');
                    statusText.textContent = isActive ? dict.active : dict.inactive;
                }

                document.documentElement.lang = lang;
                document.documentElement.dir = dict.dir;

                const systemDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
                let effectiveTheme = themePref;
                if (themePref === 'system') effectiveTheme = systemDark ? 'dark' : 'light';
                document.documentElement.setAttribute('data-theme', effectiveTheme);

                const svg = document.querySelector('.theme-icon-display');
                svg.innerHTML = icons[themePref === 'system' ? 'system' : effectiveTheme];

                document.querySelectorAll('.dropdown-item').forEach(btn => btn.classList.remove('selected'));
                document.querySelector(`[data-lang="${lang}"]`)?.classList.add('selected');
                document.querySelector(`[data-theme="${themePref}"]`)?.classList.add('selected');

                // Color the usage bar by level (warn >= 75%, danger >= 90%).
                const usageFill = document.getElementById('usage-fill');
                const pctText = (document.getElementById('usage-pct')?.textContent || '').replace('%', '').trim();
                const pct = parseInt(pctText, 10);
                if (usageFill) {
                    usageFill.classList.toggle('warn', pct >= 75 && pct < 90);
                    usageFill.classList.toggle('danger', pct >= 90);
                }

                lsSet('sub_lang', lang);
                lsSet('sub_theme', themePref);
            }

            // --- 5. DROPDOWN LOGIC ---
            let lastDropdownTrigger = null;
            function closeDropdowns() {
                document.querySelectorAll('.dropdown').forEach(d => {
                    d.classList.remove('open');
                    const btn = d.querySelector('.icon-btn');
                    btn?.classList.remove('active');
                    btn?.setAttribute('aria-expanded', 'false');
                });
            }
            function setupDropdown(id) {
                const container = document.getElementById(id);
                if (!container) return;
                const btn = container.querySelector('.icon-btn');
                btn.onclick = (e) => {
                    e.stopPropagation();
                    const willOpen = !container.classList.contains('open');
                    closeDropdowns();
                    if (willOpen) {
                        container.classList.add('open');
                        btn.classList.add('active');
                        btn.setAttribute('aria-expanded', 'true');
                        lastDropdownTrigger = btn;
                    }
                };
            }
            setupDropdown('lang-dropdown');
            setupDropdown('theme-dropdown');

            document.addEventListener('click', closeDropdowns);
            document.addEventListener('keydown', (e) => {
                if (e.key !== 'Escape') return;
                closeDropdowns();
                lastDropdownTrigger?.focus();
            });

            document.querySelectorAll('#lang-dropdown .dropdown-item').forEach(item => {
                item.onclick = () => {
                    const l = item.dataset.lang;
                    const currentTheme = currentTheme();
                    updateUI(l, currentTheme);
                };
            });

            document.querySelectorAll('#theme-dropdown .dropdown-item').forEach(item => {
                item.onclick = () => {
                    const t = item.dataset.theme;
                    const currentLang = currentLang();
                    updateUI(currentLang, t);
                };
            });

            window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
                const currentThemePref = currentTheme();
                if (currentThemePref === 'system') {
                    const currentLang = currentLang();
                    updateUI(currentLang, 'system');
                }
            });

            // --- 6. INITIALIZATION ---
            hydrateStatus();
            const savedLang = currentLang();
            const savedTheme = currentTheme();
            updateUI(savedLang, savedTheme);
        })();
