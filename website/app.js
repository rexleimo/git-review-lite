(function () {
  'use strict';

  var root = document.documentElement;
  var themeToggle = document.getElementById('theme-toggle');

  function applyTheme(theme) {
    if (theme === 'dark') {
      root.setAttribute('data-theme', 'dark');
      if (themeToggle) {
        themeToggle.textContent = '亮色';
        themeToggle.setAttribute('aria-pressed', 'true');
      }
    } else {
      root.removeAttribute('data-theme');
      if (themeToggle) {
        themeToggle.textContent = '深色';
        themeToggle.setAttribute('aria-pressed', 'false');
      }
    }
  }

  try {
    var savedTheme = window.localStorage.getItem('grl-site-theme');
    if (savedTheme === 'dark' || savedTheme === 'light') {
      applyTheme(savedTheme);
    }
  } catch (err) {
    // Ignore storage access errors
  }

  if (themeToggle) {
    themeToggle.addEventListener('click', function () {
      var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      try {
        window.localStorage.setItem('grl-site-theme', next);
      } catch (err) {
        // Ignore storage access errors
      }
    });
  }

  // Hero screenshot light/dark live toggle
  var heroShot = document.getElementById('hero-shot');
  var heroCaption = document.getElementById('hero-caption');
  var heroButtons = Array.prototype.slice.call(document.querySelectorAll('[data-hero-src]'));

  heroButtons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var src = btn.getAttribute('data-hero-src');
      var alt = btn.getAttribute('data-hero-alt') || '';
      var caption = root.getAttribute('lang') === 'en'
        ? (btn.getAttribute('data-hero-caption-en') || btn.getAttribute('data-hero-caption') || '')
        : (btn.getAttribute('data-hero-caption') || '');
      if (heroShot && src) {
        heroShot.setAttribute('src', src);
        heroShot.setAttribute('alt', alt);
      }
      if (heroCaption && caption) {
        heroCaption.textContent = caption;
      }
      heroButtons.forEach(function (other) {
        other.setAttribute('aria-pressed', other === btn ? 'true' : 'false');
      });
    });
  });

  // Promo video controls, soundtrack toggle & chapter seek
  var promoVideo = document.getElementById('promo-video');
  var videoToggle = document.getElementById('video-toggle');
  var videoMuteToggle = document.getElementById('video-mute-toggle');
  var seekButtons = Array.prototype.slice.call(document.querySelectorAll('[data-seek]'));

  function syncVideoButton() {
    if (!promoVideo || !videoToggle) return;
    var paused = promoVideo.paused;
    videoToggle.textContent = paused ? '播放演示' : '暂停演示';
    videoToggle.setAttribute('aria-pressed', paused ? 'true' : 'false');
  }

  function syncMuteButton() {
    if (!promoVideo || !videoMuteToggle) return;
    var muted = promoVideo.muted || promoVideo.volume === 0;
    videoMuteToggle.textContent = muted ? '开启配乐' : '静音';
    videoMuteToggle.setAttribute('aria-pressed', muted ? 'true' : 'false');
  }

  if (promoVideo && videoToggle) {
    promoVideo.addEventListener('play', syncVideoButton);
    promoVideo.addEventListener('pause', syncVideoButton);
    videoToggle.addEventListener('click', function () {
      if (promoVideo.paused) {
        promoVideo.play().catch(function () {});
      } else {
        promoVideo.pause();
      }
    });
    syncVideoButton();
  }

  if (promoVideo && videoMuteToggle) {
    promoVideo.addEventListener('volumechange', syncMuteButton);
    videoMuteToggle.addEventListener('click', function () {
      var nextMuted = !(promoVideo.muted || promoVideo.volume === 0);
      promoVideo.muted = nextMuted;
      if (!nextMuted && promoVideo.volume === 0) {
        promoVideo.volume = 0.85;
      }
      if (!nextMuted && promoVideo.paused) {
        promoVideo.play().catch(function () {});
      }
      syncMuteButton();
    });
    syncMuteButton();
  }

  seekButtons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      if (!promoVideo) return;
      var t = parseFloat(btn.getAttribute('data-seek') || '0');
      if (!Number.isNaN(t)) {
        promoVideo.currentTime = t;
        promoVideo.play().catch(function () {});
      }
      seekButtons.forEach(function (other) {
        other.setAttribute('aria-pressed', other === btn ? 'true' : 'false');
      });
    });
  });

  // Accessible Workbench Tabs
  var tabs = Array.prototype.slice.call(document.querySelectorAll('[role="tab"]'));
  var panels = Array.prototype.slice.call(document.querySelectorAll('[role="tabpanel"]'));

  function activateTab(activeTab) {
    var targetId = activeTab.getAttribute('aria-controls');
    tabs.forEach(function (tab) {
      var selected = tab === activeTab;
      tab.setAttribute('aria-selected', selected ? 'true' : 'false');
      tab.setAttribute('tabindex', selected ? '0' : '-1');
    });
    panels.forEach(function (panel) {
      if (panel.id === targetId) {
        panel.removeAttribute('hidden');
      } else {
        panel.setAttribute('hidden', '');
      }
    });
  }

  tabs.forEach(function (tab, index) {
    tab.setAttribute('tabindex', index === 0 ? '0' : '-1');
    tab.addEventListener('click', function () {
      activateTab(tab);
    });
    tab.addEventListener('keydown', function (event) {
      var nextIndex = -1;
      if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
      else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + tabs.length) % tabs.length;
      else if (event.key === 'Home') nextIndex = 0;
      else if (event.key === 'End') nextIndex = tabs.length - 1;
      if (nextIndex >= 0) {
        event.preventDefault();
        tabs[nextIndex].focus();
        activateTab(tabs[nextIndex]);
      }
    });
  });

  // Copy local install commands
  var copyBtn = document.getElementById('copy-cmd-btn');
  var installText = [
    'git clone https://github.com/rexleimo/git-review-lite.git',
    'cd git-review-lite && bun install',
    'bun run start',
  ].join('\n');
  var copyTimer = 0;

  if (copyBtn) {
    copyBtn.addEventListener('click', function () {
      function markCopied() {
        var lang = root.getAttribute('lang') === 'en' ? 'en' : 'zh';
        copyBtn.textContent = lang === 'en' ? 'Copied!' : '已复制命令';
        if (copyTimer) window.clearTimeout(copyTimer);
        copyTimer = window.setTimeout(function () {
          copyBtn.textContent = lang === 'en' ? 'Copy source commands' : '复制源码命令';
          copyTimer = 0;
        }, 2000);
      }

      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(installText).then(markCopied).catch(function () {});
      } else {
        var area = document.createElement('textarea');
        area.value = installText;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.left = '-9999px';
        document.body.appendChild(area);
        area.select();
        try {
          document.execCommand('copy');
          markCopied();
        } catch (err) {
          // Ignore clipboard errors
        }
        document.body.removeChild(area);
      }
    });
  }

  // OS Auto-Detection for Platform Download Cards
  var ua = (navigator.userAgent || '').toLowerCase();
  var detectedOs = ua.indexOf('mac') >= 0 ? 'mac' : (ua.indexOf('win') >= 0 ? 'win' : '');
  if (detectedOs) {
    var recCard = document.querySelector('[data-platform="' + detectedOs + '"]');
    if (recCard) {
      recCard.classList.add('is-recommended');
      var badge = recCard.querySelector('[data-rec-badge]');
      if (badge) badge.removeAttribute('hidden');
    }
  }

  // Bilingual ZH / EN Switcher (zero reload, persisted in localStorage)
  var I18N_EN = {
    nav_demo: 'Promo Film',
    nav_matrix: 'Compare',
    nav_workbench: 'Workbench',
    nav_formats: 'Multi-Format',
    nav_install: 'Download',
    nav_theme_dark: 'Dark',
    nav_download: 'Get App',
    hero_title: 'A wild, crystal-clear review desk for AI-written code',
    hero_lede: 'Codex and Claude rewrite twenty files in seconds. Keep IDEA 3-column diffs and GitHub Desktop rhythm, bundle every review note to Codex Agent, and start fast with first-run onboarding.',
    hero_cta_primary: 'Download Latest',
    hero_cta_secondary: 'Watch Promo Film',
    hero_btn_light: 'Light 3-Col',
    hero_btn_dark: 'Dark 3-Col',
    hero_caption_light: 'Light 3-column panoramic view with bidirectional adoption and persistent undo',
    demo_title: '32-second launch film: 3-column diff, Codex Agent bundling & onboarding',
    demo_lead: 'Shows the AI review gap, IDEA-style bidirectional adoption, multi-format previews, one-click Codex Agent review bundling, and the first-run spotlight tour.',
    chap_intro: 'Pain Point',
    chap_3col: '3-Col Diff',
    chap_tree: 'Tree & Revert',
    chap_formats: 'Multi-Format',
    chap_codex: 'Codex Agent',
    chap_guide: 'Onboarding',
    why_title: 'Code editors write code. GitReviewLite is built purely for AI-era review',
    why_lead: 'Collapsed chat diffs only work for three lines, and full editors invite accidental edits and distractions. Inspect whole AI deliveries on a focused review desk.',
    why_col_angle: 'Key Advantage',
    why_col_pain: 'Traditional Limit',
    why_col_ours: 'GitReviewLite Approach',
    why_r1_k: 'IDEA 3-column bidirectional adoption',
    why_r1_p: 'Side-by-side diffs make it hard to cherry-pick 80% good AI edits from 20% mistakes',
    why_r1_o: 'Left | Result | Right with curved ribbons, accept/skip arrows, and persistent undo stack',
    why_r2_k: 'Dedicated review desk, zero mis-edits',
    why_r2_p: 'Editors risk accidental keystrokes, indexing lag, and plugin clutter',
    why_r2_o: 'No cursor edits, zero IDE bloat, built-in reviewed/unreviewed status and per-file notes',
    why_r3_k: 'All-artifact multimodal preview',
    why_r3_p: 'Videos, images, PDFs, tables, and SQLite databases scatter across separate apps',
    why_r3_o: 'Play, zoom, render docs, and browse read-only SQLite tables inside one repo tree',
    why_r4_k: 'Commit Graph + Worktrees + hunk staging',
    why_r4_p: 'Parallel AI branches are tedious to switch and whole-file staging is too coarse',
    why_r4_o: 'Color-coded branch topology, topbar WT switcher, and surgical single-hunk staging',
    why_r5_k: 'Codex Agent bundling + onboarding',
    why_r5_p: 'Copy-pasting line notes to AI is error-prone and new users miss key controls',
    why_r5_o: 'One-click bundle of annotations, file notes & diff overview with live streaming; 5-step non-blocking spotlight tour on first launch',
    matrix_title: 'Why no heavy editor: built purely for review',
    matrix_lead: 'Master diff review and delivery confirmation without competing with your coding editor or forcing terminal scrolling.',
    matrix_col_cap: 'Capability',
    matrix_col_ide: 'IDEs & Code Editors',
    matrix_col_term: 'Terminal & Chat',
    matrix_r1: '3-column panoramic diff funnels',
    matrix_r1_g: 'Default 3-column + 4-color semantics',
    matrix_r1_i: 'Mostly side-by-side or unified diff',
    matrix_r1_t: 'Plain line-by-line scrolling',
    matrix_r2: 'Inline Git Blame jump to commit',
    matrix_r2_g: 'Popover card jumps straight to commit diff',
    matrix_r2_i: 'Requires extensions and sidebars',
    matrix_r2_t: 'Manual CLI commands per line',
    matrix_r3: 'Single-hunk stage & unstage',
    matrix_r3_g: 'Stage or revert the selected block directly',
    matrix_r3_i: 'Supported across scattered menus',
    matrix_r3_t: 'Interactive CLI prone to slips',
    matrix_r4: 'Multi-worktree & command palette',
    matrix_r4_g: 'Topbar worktree switcher + Ctrl+K palette',
    matrix_r4_i: 'Usually requires multiple windows',
    matrix_r4_t: 'Manual path switching',
    matrix_r7: 'Graphical commit topology & file tree',
    matrix_r7_g: 'Color Commit Graph + per-commit tree + revert/branch',
    matrix_r7_i: 'Often requires plugins or extra windows',
    matrix_r7_t: 'Plain ASCII log is hard to follow',
    matrix_r8: 'Review progress & file notes',
    matrix_r8_g: 'Reviewed checklist, notes, zero mis-edit guard',
    matrix_r8_i: 'No built-in review tracking',
    matrix_r8_t: 'No review state',
    matrix_r5: 'Video, image, CSV & SQLite viewer',
    matrix_r5_g: 'Same tree read-only preview + SQLite tables',
    matrix_r5_i: 'Needs multiple third-party plugins',
    matrix_r5_t: 'No visual preview',
    matrix_r6: 'Local-first privacy & zero editor weight',
    matrix_r6_g: 'No upload, no login, no indexing lag',
    matrix_r6_i: 'Loads full index and language servers',
    matrix_r6_t: 'Lightweight but hard to inspect',
    matrix_r9: 'Codex / ChatGPT Agent review bundling',
    matrix_r9_g: 'Auto-bundles tags, notes & overview with streaming & approvals',
    matrix_r9_i: 'Manual copy-paste into plugins',
    matrix_r9_t: 'Scattered across chat threads',
    matrix_r10: 'First-run interactive onboarding tour',
    matrix_r10_g: '5-step spotlight tour, replay via ? Guide or Ctrl+K',
    matrix_r10_i: 'Long docs, scattered controls',
    matrix_r10_t: 'No visual guide',
    workbench_title: 'Classic diff craft, built to drive fast',
    workbench_lead: 'Switch between six real captures from 3-column adoption and revert to Codex Agent bundling and first-run onboarding.',
    tab_codex: 'Codex Agent',
    tab_onboarding: 'Onboarding',
    formats_title: 'AI ships more than code. Inspect it all here',
    formats_lead: 'The Files tab is a full read-only repository browser for videos, images, SQLite databases, Markdown, and spreadsheets.',
    fmt_db_name: 'SQLite & Tables',
    fmt_db_desc: 'Built-in read-only SQLite table pagination and schema view alongside CSV/TSV',
    install_title: 'Download the build, or run in three commands',
    install_lead: 'No cloud uploads, no accounts, no telemetry. Every diff, SQLite read, and Git action runs locally on your machine.',
    dl_recommended: 'Recommended for your OS',
    dl_mac_btn: 'Download macOS Build',
    dl_win_btn: 'Download Windows Build',
    install_releases_btn: 'Browse All Releases',
    install_copy_btn: 'Copy source commands',
    install_side_title: 'Automated builds & custom site',
    install_side_desc: 'Cross-platform builds ship with SHA256 checksums via GitHub Actions while this static site runs independently at git.rexai.top.',
  };

  var zhDefaults = {};
  var i18nNodes = Array.prototype.slice.call(document.querySelectorAll('[data-i18n]'));
  i18nNodes.forEach(function (el) {
    zhDefaults[el.getAttribute('data-i18n')] = el.textContent;
  });

  var langToggle = document.getElementById('lang-toggle');
  function applyLang(lang) {
    var isEn = lang === 'en';
    root.setAttribute('lang', isEn ? 'en' : 'zh-CN');
    i18nNodes.forEach(function (el) {
      var key = el.getAttribute('data-i18n');
      if (isEn && I18N_EN[key]) {
        el.textContent = I18N_EN[key];
      } else if (zhDefaults[key]) {
        el.textContent = zhDefaults[key];
      }
    });
    if (themeToggle) {
      var isDark = root.getAttribute('data-theme') === 'dark';
      themeToggle.textContent = isEn ? (isDark ? 'Light' : 'Dark') : (isDark ? '亮色' : '深色');
    }
    if (langToggle) {
      langToggle.textContent = isEn ? '中文' : 'EN';
      langToggle.setAttribute('aria-pressed', isEn ? 'true' : 'false');
    }
    var activeHeroBtn = heroButtons.filter(function (b) {
      return b.getAttribute('aria-pressed') === 'true';
    })[0];
    if (heroCaption && activeHeroBtn) {
      heroCaption.textContent = isEn
        ? (activeHeroBtn.getAttribute('data-hero-caption-en') || activeHeroBtn.getAttribute('data-hero-caption') || '')
        : (activeHeroBtn.getAttribute('data-hero-caption') || '');
    }
  }

  try {
    var savedLang = window.localStorage.getItem('grl-site-lang');
    if (savedLang === 'en') applyLang('en');
  } catch (err) {
    // Ignore storage errors
  }

  if (langToggle) {
    langToggle.addEventListener('click', function () {
      var next = root.getAttribute('lang') === 'en' ? 'zh' : 'en';
      applyLang(next);
      try {
        window.localStorage.setItem('grl-site-lang', next);
      } catch (err) {
        // Ignore storage errors
      }
    });
  }
})();
