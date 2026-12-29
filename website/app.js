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
      var caption = btn.getAttribute('data-hero-caption') || '';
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
        copyBtn.textContent = '已复制命令';
        if (copyTimer) window.clearTimeout(copyTimer);
        copyTimer = window.setTimeout(function () {
          copyBtn.textContent = '复制源码命令';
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
})();
