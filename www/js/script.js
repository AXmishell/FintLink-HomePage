(async function () {
  'use strict';

  var SOCIAL_ICONS = {
    github: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .5C5.73.5.5 5.73.5 12a11.5 11.5 0 0 0 7.86 10.92c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.36-3.88-1.36-.53-1.34-1.29-1.7-1.29-1.7-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.56-.29-5.25-1.28-5.25-5.7 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11 11 0 0 1 5.79 0c2.2-1.49 3.18-1.18 3.18-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.43-2.7 5.41-5.27 5.69.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 23.5 12C23.5 5.73 18.27.5 12 .5z"/></svg>',
    mail: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2"></rect><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"></path></svg>',
    rss: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 11a9 9 0 0 1 9 9"></path><path d="M4 4a16 16 0 0 1 16 16"></path><circle cx="5" cy="19" r="1.5" fill="currentColor" stroke="none"></circle></svg>',
    globe: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><path d="M3 12h18"></path><path d="M12 3a15 15 0 0 1 0 18a15 15 0 0 1 0-18z"></path></svg>'
  };
  var INTERNAL_VIEWS = ['home', 'friends', 'sites', 'about'];

  var siteConfig = null;
  var defaultMeta = { title: '', description: '' };
  var embeddedConfig = document.getElementById('site-config');
  if (embeddedConfig) {
    try {
      siteConfig = JSON.parse(embeddedConfig.textContent);
    } catch (err) {
      console.warn('读取页面内置配置失败，改为从接口读取。', err);
    }
  }

  if (!siteConfig) {
    try {
      var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      var timer = controller ? setTimeout(function () { controller.abort(); }, 3000) : null;
      var response = await fetch('/api/site', {
        cache: 'no-store',
        signal: controller ? controller.signal : undefined
      });
      if (timer) clearTimeout(timer);
      if (response.ok) siteConfig = await response.json();
    } catch (err) {
      console.warn('读取后台配置失败，使用页面内置内容。', err);
    }
  }

  try {
    if (siteConfig) renderConfiguredSite(siteConfig);
  } finally {
    document.body.classList.remove('booting');
  }

  var menuBtn = document.getElementById('menuBtn');
  var mobileMenu = document.getElementById('mobileMenu');
  var video = document.getElementById('bgVideo');
  var videoBtn = document.getElementById('videoBtn');
  var toast = document.getElementById('toast');
  var toastTimer = null;

  var views = Array.prototype.slice.call(document.querySelectorAll('.view'));
  var page = document.querySelector('.page');
  var navDrops = Array.prototype.slice.call(document.querySelectorAll('.nav-drop'));
  var viewLinks = Array.prototype.slice.call(
    document.querySelectorAll('.nav-links a[data-view], .mobile-menu a[data-view]')
  );
  var navLinks = document.querySelector('.nav-links');
  var navGlass = navLinks ? navLinks.querySelector('.nav-glass') : null;
  var navGlassLinks = navLinks
    ? Array.prototype.slice.call(navLinks.children).filter(function (child) {
        return child.tagName === 'A' && child.dataset.view;
      })
    : [];
  var lastGlassActive = null;
  var navGlassMoveTimer = null;
  var viewNames = views.map(function (view) { return view.dataset.view; });
  var currentView = 'home';
  var mobileShell = window.matchMedia(
    '(max-width: 900px), (max-width: 1100px) and (max-height: 500px) and (pointer: coarse)'
  );
  var glassRaf = 0;

  if (navGlass) navGlass.classList.add('is-init');

  /* 提示条 */
  function showToast(message) {
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toast.classList.remove('show');
    }, 2200);
  }

  /* 移动端菜单 */
  function setMenu(open) {
    mobileMenu.classList.toggle('open', open);
    menuBtn.setAttribute('aria-expanded', String(open));
    menuBtn.setAttribute('aria-label', open ? '关闭菜单' : '打开菜单');
    if (page) page.classList.toggle('menu-open', open);
  }

  /* 桌面端下拉菜单 */
  var hoverCapable = window.matchMedia('(hover: hover) and (pointer: fine)');

  function clearDropTimer(drop) {
    if (drop.__closeTimer) {
      clearTimeout(drop.__closeTimer);
      drop.__closeTimer = null;
    }
  }

  function openDrop(drop, byHover) {
    clearDropTimer(drop);
    drop.classList.add('open');
    drop.querySelector('.nav-drop-btn').setAttribute('aria-expanded', 'true');
    drop.dataset.hoverOpen = byHover ? 'true' : 'false';
  }

  function closeDrop(drop) {
    clearDropTimer(drop);
    drop.classList.remove('open');
    drop.querySelector('.nav-drop-btn').setAttribute('aria-expanded', 'false');
    drop.dataset.hoverOpen = 'false';
  }

  function closeDrops() {
    navDrops.forEach(closeDrop);
  }

  navDrops.forEach(function (drop) {
    var btn = drop.querySelector('.nav-drop-btn');

    btn.addEventListener('click', function (event) {
      event.stopPropagation();

      /* 悬浮已经展开时，点击改为固定展开，避免鼠标还没移开就被关掉 */
      if (drop.classList.contains('open') && drop.dataset.hoverOpen === 'true') {
        drop.dataset.hoverOpen = 'false';
        clearDropTimer(drop);
        return;
      }

      var willOpen = !drop.classList.contains('open');
      closeDrops();
      if (willOpen) openDrop(drop, false);
    });

    /* 有精确指针的设备上，悬浮自动展开 */
    drop.addEventListener('mouseenter', function () {
      if (!hoverCapable.matches) return;
      if (drop.classList.contains('open')) {
        clearDropTimer(drop);
        return;
      }
      closeDrops();
      openDrop(drop, true);
    });

    /* 离开按钮和子菜单后延迟关闭，给指针穿过间隙留时间 */
    drop.addEventListener('mouseleave', function () {
      if (!hoverCapable.matches) return;
      if (!drop.classList.contains('open') || drop.dataset.hoverOpen !== 'true') return;

      clearDropTimer(drop);
      drop.__closeTimer = setTimeout(function () {
        drop.__closeTimer = null;
        closeDrop(drop);
      }, 180);
    });

    drop.querySelector('.nav-drop-menu').addEventListener('click', function (event) {
      if (event.target.closest('a')) closeDrops();
    });
  });

  document.addEventListener('click', function (event) {
    if (!event.target.closest('.nav-drop')) closeDrops();
  });

  menuBtn.addEventListener('click', function () {
    setMenu(!mobileMenu.classList.contains('open'));
  });

  mobileMenu.addEventListener('click', function (event) {
    if (event.target.closest('a')) setMenu(false);
  });

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') {
      setMenu(false);
      closeDrops();
    }
  });

  window.addEventListener('resize', scheduleGlassSync, { passive: true });

  function syncShellMode() {
    if (!mobileShell.matches) setMenu(false);
    scheduleGlassSync();
  }

  if (mobileShell.addEventListener) {
    mobileShell.addEventListener('change', syncShellMode);
  } else if (mobileShell.addListener) {
    mobileShell.addListener(syncShellMode);
  }

  /* ============ 视图切换 ============ */
  function viewFromHash() {
    var name = (location.hash || '').replace(/^#/, '');
    return viewNames.indexOf(name) !== -1 ? name : 'home';
  }

  function markActive(name) {
    viewLinks.forEach(function (link) {
      var active = link.dataset.view === name;
      link.classList.toggle('active', active);
      if (active) {
        link.setAttribute('aria-current', 'page');
      } else {
        link.removeAttribute('aria-current');
      }
    });
    syncNavGlass();
  }

  /* 合并 resize / 字体加载等触发的玻璃滑块重排 */
  function scheduleGlassSync() {
    if (glassRaf) return;
    glassRaf = requestAnimationFrame(function () {
      glassRaf = 0;
      syncNavGlass();
    });
  }

  /* 把玻璃滑块对齐到桌面导航的当前选中项 */
  function syncNavGlass() {
    if (!navGlass || !navLinks || !navGlassLinks.length) return;

    var activeLink = null;
    for (var i = 0; i < navGlassLinks.length; i += 1) {
      if (navGlassLinks[i].classList.contains('active')) {
        activeLink = navGlassLinks[i];
        break;
      }
    }

    if (!activeLink || !activeLink.offsetWidth || mobileShell.matches) {
      navLinks.classList.remove('has-glass');
      lastGlassActive = null;
      return;
    }

    navGlass.style.setProperty('--glass-x', activeLink.offsetLeft + 'px');
    navGlass.style.setProperty('--glass-w', activeLink.offsetWidth + 'px');
    navGlass.style.setProperty('--glass-h', activeLink.offsetHeight + 'px');
    navLinks.classList.add('has-glass');

    /* 切换视图时给玻璃加一道扫过的高光 */
    if (lastGlassActive && lastGlassActive !== activeLink) {
      navGlass.classList.remove('is-moving');
      void navGlass.offsetWidth;
      navGlass.classList.add('is-moving');
      clearTimeout(navGlassMoveTimer);
      navGlassMoveTimer = setTimeout(function () {
        navGlass.classList.remove('is-moving');
      }, 600);
    }
    lastGlassActive = activeLink;
  }

  function switchView(name, options) {
    options = options || {};
    if (viewNames.indexOf(name) === -1) name = 'home';
    closeDrops();

    views.forEach(function (view) {
      view.hidden = view.dataset.view !== name;
    });
    markActive(name);

    var changed = currentView !== name;
    currentView = name;

    if (options.updateHash !== false) {
      var hash = '#' + name;
      if (location.hash !== hash) history.pushState(null, '', hash);
    }

    if (options.scroll === true || (changed && options.scroll !== false)) {
      // 移动端文档本身被锁住，滚动发生在 .page 内部
      if (page) page.scrollTop = 0;
      window.scrollTo(0, 0);
    }

    syncPageMeta();
  }

  viewLinks.forEach(function (link) {
    link.addEventListener('click', function (event) {
      event.preventDefault();
      switchView(link.dataset.view, { updateHash: true });
      setMenu(false);
    });
  });

  document.querySelectorAll('[data-goto]').forEach(function (link) {
    link.addEventListener('click', function (event) {
      event.preventDefault();
      switchView(link.dataset.goto, { updateHash: true });
      setMenu(false);
    });
  });

  function syncPageMeta() {
    var isAbout = currentView === 'about';

    if (!isAbout) {
      if (defaultMeta.title) document.title = defaultMeta.title;
      setMeta('name', 'description', defaultMeta.description || '');
      return;
    }

    var titleEl = document.getElementById('aboutTitle');
    var introEl = document.getElementById('aboutIntro');
    var siteName = siteConfig && siteConfig.site ? String(siteConfig.site.name || '') : '';
    var aboutTitle = titleEl ? titleEl.textContent.trim() : '关于我们';
    document.title = aboutTitle + (siteName ? ' · ' + siteName : '');
    if (introEl && introEl.textContent.trim()) {
      setMeta('name', 'description', introEl.textContent.trim());
    } else if (defaultMeta.description) {
      setMeta('name', 'description', defaultMeta.description);
    }
  }

  /* 浏览器前进 / 后退 */
  function syncFromLocation() {
    var name = viewFromHash();
    if (name !== currentView) {
      switchView(name, { updateHash: false, scroll: false });
    }
    syncPageMeta();
  }
  window.addEventListener('popstate', syncFromLocation);
  window.addEventListener('hashchange', syncFromLocation);

  /* ============ 背景视频暂停 / 播放 ============ */
  function syncVideoButton() {
    var paused = video.paused;
    videoBtn.title = paused ? '播放背景视频' : '暂停背景视频';
    videoBtn.setAttribute('aria-label', videoBtn.title);
    videoBtn.querySelector('.icon-pause').hidden = paused;
    videoBtn.querySelector('.icon-play').hidden = !paused;
  }

  videoBtn.addEventListener('click', function () {
    if (video.paused) {
      var playing = video.play();
      if (playing && playing.catch) {
        playing.catch(function () {
          showToast('背景视频暂时无法播放');
        });
      }
      showToast('背景视频已继续播放');
    } else {
      video.pause();
      showToast('背景视频已暂停');
    }
  });

  video.addEventListener('play', syncVideoButton);
  video.addEventListener('pause', syncVideoButton);
  syncVideoButton();

  /* ============ 后台配置渲染 ============ */
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (char) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char];
    });
  }

  function safeUrl(raw) {
    var url = String(raw == null ? '' : raw).trim();
    if (!url) return '#';
    if (url.charAt(0) === '#' || /^https?:\/\//i.test(url) || /^mailto:/i.test(url) || /^tel:/i.test(url)) return url;
    return '#';
  }

  function safeAsset(raw) {
    var url = String(raw == null ? '' : raw).trim();
    if (!url) return '';
    if (/^(https?:\/\/|\/|\.{1,2}\/)/i.test(url)) return url;
    return '';
  }

  function renderFooterFiling(id, text, url) {
    var element = document.getElementById(id);
    if (!element) return;
    var value = String(text || '').trim();
    if (!value) {
      element.hidden = true;
      return;
    }
    element.textContent = value;
    var link = safeUrl(url);
    if (/^https?:\/\//i.test(link)) {
      element.setAttribute('href', link);
      element.setAttribute('target', '_blank');
      element.setAttribute('rel', 'noopener noreferrer');
    } else {
      element.removeAttribute('href');
      element.removeAttribute('target');
      element.removeAttribute('rel');
    }
    element.hidden = false;
  }

  function linkAttrs(raw) {
    var url = String(raw == null ? '' : raw).trim();
    if (url.charAt(0) === '#') {
      var view = url.slice(1);
      if (INTERNAL_VIEWS.indexOf(view) !== -1) {
        return { html: 'href="#' + view + '" data-goto="' + view + '"', external: false };
      }
    }
    var safe = safeUrl(url);
    var external = /^https?:\/\//i.test(safe);
    return {
      html: 'href="' + esc(safe) + '"' + (external ? ' target="_blank" rel="noopener noreferrer"' : ''),
      external: external
    };
  }

  function socialHtml(item) {
    var icon = SOCIAL_ICONS[item && item.icon] || SOCIAL_ICONS.globe;
    var url = safeUrl(item && item.url);
    var external = /^https?:\/\//i.test(url);
    var label = esc((item && item.label) || '');
    return '<a href="' + esc(url) + '"' + (external ? ' target="_blank" rel="noopener noreferrer"' : '') +
      ' title="' + label + '" aria-label="' + label + '">' + icon + '</a>';
  }

  function setText(selector, value) {
    var el = document.querySelector(selector);
    if (el && value != null) el.textContent = String(value);
  }

  function setMeta(attribute, key, content) {
    var selector = 'meta[' + attribute + '="' + key + '"]';
    var el = document.head.querySelector(selector);
    if (!content) {
      if (el) el.remove();
      return;
    }
    if (!el) {
      el = document.createElement('meta');
      el.setAttribute(attribute, key);
      document.head.appendChild(el);
    }
    el.setAttribute('content', content);
  }

  function setLink(rel, href, type) {
    var el = document.head.querySelector('link[rel="' + rel + '"]');
    if (!href) return;
    if (!el) {
      el = document.createElement('link');
      el.setAttribute('rel', rel);
      document.head.appendChild(el);
    }
    el.setAttribute('href', href);
    if (type) {
      el.setAttribute('type', type);
    } else {
      el.removeAttribute('type');
    }
  }

  function applySeo(site) {
    var title = site.title || '';
    var description = site.description || '';
    var siteUrl = /^https?:\/\//i.test(site.url || '') ? site.url : '';
    var ogTitle = site.ogTitle || title;
    var ogDescription = site.ogDescription || description;
    var ogImage = site.ogImage || '';

    if (title) document.title = title;

    setMeta('name', 'description', description);
    setMeta('name', 'keywords', site.keywords || '');
    setMeta('name', 'author', site.author || '');
    setMeta('name', 'robots', site.robots || 'index,follow');
    setMeta('property', 'og:type', 'website');
    setMeta('property', 'og:locale', 'zh_CN');
    setMeta('property', 'og:title', ogTitle);
    setMeta('property', 'og:description', ogDescription);
    setMeta('property', 'og:site_name', site.name || site.logoAlt || title);

    if (siteUrl) {
      setLink('canonical', siteUrl);
      setMeta('property', 'og:url', siteUrl);
    }

    if (ogImage && siteUrl && !/^https?:\/\//i.test(ogImage)) {
      try {
        ogImage = new URL(ogImage, siteUrl).href;
      } catch (err) {
        // 保留原始相对路径
      }
    }

    setMeta('property', 'og:image', ogImage);

    var twitterCard = site.twitterCard || (ogImage ? 'summary_large_image' : 'summary');
    setMeta('name', 'twitter:card', twitterCard);
    setMeta('name', 'twitter:title', ogTitle);
    setMeta('name', 'twitter:description', ogDescription);
    setMeta('name', 'twitter:image', ogImage);

    if (site.favicon) {
      setLink('icon', site.favicon, /\.svg(\?|$)/i.test(site.favicon) ? 'image/svg+xml' : '');
    }
  }

  function setAboutEnabled(enabled) {
    document.querySelectorAll('a[data-view="about"]').forEach(function (link) {
      link.hidden = !enabled;
    });

    var view = document.getElementById('view-about');
    if (!enabled && view && view.parentNode) {
      view.parentNode.removeChild(view);
    }
  }

  function renderAbout(about) {
    var section = document.getElementById('aboutContent');
    var view = document.getElementById('view-about');
    if (!section || !view) return;

    var data = about && typeof about === 'object' ? about : null;
    if (!data || data.enabled !== true) {
      setAboutEnabled(false);
      return;
    }

    setAboutEnabled(true);

    var title = String(data.title || '').trim() || '关于我们';
    var titleEl = document.getElementById('aboutTitle');
    if (titleEl) titleEl.textContent = title;

    var intro = String(data.intro || '').trim();
    var introEl = document.getElementById('aboutIntro');
    if (introEl) {
      introEl.textContent = intro;
      introEl.hidden = !intro;
    }

    var paragraphs = (Array.isArray(data.paragraphs) ? data.paragraphs : [])
      .map(function (item) { return String(item == null ? '' : item).trim(); })
      .filter(Boolean);
    var copy = document.getElementById('aboutCopy');
    if (copy) {
      copy.innerHTML = paragraphs.map(function (item) {
        return '<p>' + esc(item).replace(/\n/g, '<br>') + '</p>';
      }).join('');
      copy.hidden = !paragraphs.length;
    }

    var facts = (Array.isArray(data.facts) ? data.facts : []).filter(function (item) {
      return item && (String(item.label || '').trim() || String(item.value || '').trim());
    });
    var factsEl = document.getElementById('aboutFacts');
    if (factsEl) {
      factsEl.innerHTML = facts.map(function (item) {
        return '<div class="about-fact">' +
          '<dt>' + esc(item.label || '') + '</dt>' +
          '<dd>' + esc(item.value || '') + '</dd>' +
        '</div>';
      }).join('');
      factsEl.hidden = !facts.length;
    }

    var timeline = (Array.isArray(data.timeline) ? data.timeline : []).filter(function (item) {
      return item && (
        String(item.date || '').trim() ||
        String(item.title || '').trim() ||
        String(item.desc || '').trim()
      );
    });
    var timelineEl = document.getElementById('aboutTimeline');
    if (timelineEl) {
      timelineEl.innerHTML = timeline.map(function (item) {
        return '<li class="about-timeline-item">' +
          (String(item.date || '').trim()
            ? '<span class="about-timeline-date">' + esc(item.date) + '</span>'
            : '') +
          (String(item.title || '').trim()
            ? '<h3 class="about-timeline-title">' + esc(item.title) + '</h3>'
            : '') +
          (String(item.desc || '').trim()
            ? '<p class="about-timeline-desc">' + esc(item.desc) + '</p>'
            : '') +
        '</li>';
      }).join('');
      timelineEl.hidden = !timeline.length;
    }

    section.hidden = false;
  }

  function renderConfiguredSite(config) {
    var site = config.site || {};
    var profile = config.profile || {};
    var nav = config.nav || {};
    var friends = config.friends || {};
    var friendItems = Array.isArray(friends.items) ? friends.items : [];
    var year = new Date().getFullYear();

    applySeo(site);
    defaultMeta.title = site.title || document.title;
    defaultMeta.description = site.description || '';

    var brandLogo = document.querySelector('.brand-logo');
    if (brandLogo) {
      var logo = safeAsset(site.logo);
      if (logo) brandLogo.setAttribute('src', logo);
      brandLogo.setAttribute('alt', site.logoAlt || '');
    }
    var brandLink = document.querySelector('.brand');
    if (brandLink && site.logoAlt) brandLink.setAttribute('aria-label', site.logoAlt + ' 首页');

    var videoEl = document.getElementById('bgVideo');
    var sourceEl = videoEl ? videoEl.querySelector('source') : null;
    if (videoEl && sourceEl && site.backgroundVideo && sourceEl.getAttribute('src') !== site.backgroundVideo) {
      sourceEl.setAttribute('src', site.backgroundVideo);
      videoEl.load();
      var playback = videoEl.play();
      if (playback && playback.catch) playback.catch(function () {});
    }

    setText('#profile .eyebrow', profile.eyebrow);
    setText('#profile .name', profile.name);
    setText('#profile .handle', profile.handle);

    var avatarImage = document.getElementById('avatarImage');
    var avatarLetter = document.getElementById('avatarLetter');
    var avatarSrc = safeAsset(profile.avatarImage);
    if (avatarImage) {
      var showAvatarLetter = function () {
        avatarImage.hidden = true;
        if (avatarLetter) {
          avatarLetter.textContent = profile.avatar || 'F';
          avatarLetter.hidden = false;
        }
      };

      if (avatarSrc) {
        avatarImage.onerror = showAvatarLetter;
        avatarImage.src = avatarSrc;
        avatarImage.hidden = false;
        if (avatarLetter) avatarLetter.hidden = true;
      } else {
        avatarImage.onerror = null;
        avatarImage.hidden = true;
        if (avatarLetter) {
          avatarLetter.textContent = profile.avatar || 'F';
          avatarLetter.hidden = false;
        }
      }
    }

    var desc = document.querySelector('#profile .desc');
    if (desc) desc.innerHTML = esc(profile.description || '').replace(/\n/g, '<br>');

    var urlPill = document.querySelector('#profile .url-pill');
    if (urlPill) {
      var profileUrl = safeUrl(profile.url);
      urlPill.setAttribute('href', profileUrl);
      urlPill.innerHTML = SOCIAL_ICONS.globe + esc(profile.urlText || '');
      if (/^https?:\/\//i.test(profileUrl)) {
        urlPill.setAttribute('target', '_blank');
        urlPill.setAttribute('rel', 'noopener noreferrer');
      } else {
        urlPill.removeAttribute('target');
        urlPill.removeAttribute('rel');
      }
    }

    var socials = document.querySelector('#profile .socials');
    if (socials) {
      socials.innerHTML = (Array.isArray(profile.socials) ? profile.socials : []).map(socialHtml).join('');
    }

    renderAbout(config.about);

    var siteGrid = document.getElementById('siteGrid');
    if (siteGrid) {
      var sites = Array.isArray(nav.sites) ? nav.sites : [];
      siteGrid.innerHTML = sites.map(function (item) {
        var link = linkAttrs(item.url);
        return '<a class="site-card" ' + link.html + '>' +
          '<span class="site-icon" aria-hidden="true">' + esc(item.icon || '🌐') + '</span>' +
          '<span class="site-body">' +
            '<span class="site-name">' + esc(item.name || '') + '</span>' +
            '<span class="site-desc">' + esc(item.desc || '') + '</span>' +
          '</span>' +
          '<span class="site-arrow" aria-hidden="true">' + (link.external ? '↗' : '→') + '</span>' +
        '</a>';
      }).join('');
    }

    /* 关于我们已固定在主导航，旧配置里若还保留 #about 工具项则不再渲染，避免重复入口 */
    var tools = (Array.isArray(nav.tools) ? nav.tools : []).filter(function (item) {
      return String((item && item.url) || '').trim() !== '#about';
    });
    var toolsMenu = document.getElementById('toolsMenu');
    if (toolsMenu) {
      toolsMenu.innerHTML = tools.map(function (item) {
        var link = linkAttrs(item.url);
        return '<a ' + link.html + '>' +
          '<span class="drop-icon" aria-hidden="true">' + esc(item.icon || '🔗') + '</span>' +
          '<span class="drop-info">' +
            '<span class="drop-title">' + esc(item.name || '') + '</span>' +
            '<span class="drop-desc">' + esc(item.desc || '') + '</span>' +
          '</span>' +
          (link.external ? '<span class="drop-go" aria-hidden="true">↗</span>' : '') +
        '</a>';
      }).join('');
    }

    var mobileTools = document.getElementById('mobileTools');
    if (mobileTools) {
      mobileTools.innerHTML = tools.map(function (item) {
        var link = linkAttrs(item.url);
        return '<a class="mobile-sub" ' + link.html + '>' + esc(item.name || '') +
          (link.external ? ' <span class="mobile-ext" aria-hidden="true">↗</span>' : '') +
        '</a>';
      }).join('');
    }

    var friendGrid = document.getElementById('friendGrid');
    if (friendGrid) {
      friendGrid.innerHTML = friendItems.map(function (item) {
        var url = safeUrl(item.url);
        var external = /^https?:\/\//i.test(url);
        return '<a class="friend-card" href="' + esc(url) + '"' + (external ? ' target="_blank" rel="noopener noreferrer"' : '') + '>' +
          '<span class="friend-avatar" aria-hidden="true">' + esc(item.icon || '🤝') + '</span>' +
          '<span class="friend-info">' +
            '<span class="friend-name">' + esc(item.name || '') + '</span>' +
            '<span class="friend-desc">' + esc(item.desc || '') + '</span>' +
          '</span>' +
          '<span class="friend-go" aria-hidden="true">↗</span>' +
        '</a>';
      }).join('');
    }

    var friendNote = document.getElementById('friendNote');
    if (friendNote) {
      var email = String(friends.email || '');
      friendNote.innerHTML = esc(friends.note || '') +
        (email ? ' <a href="mailto:' + esc(email) + '">' + esc(email) + '</a>' : '');
    }

    var footerText = document.getElementById('footerText');
    if (footerText) {
      footerText.textContent = String(site.footerText || '').replace(/\{year\}/g, String(year));
    }

    var footerCredit = document.getElementById('footerCredit');
    if (footerCredit) {
      var creditText = String(site.footerCreditText || '');
      var creditUrl = safeUrl(site.footerCreditUrl);
      var creditLink = '';
      if (creditText) {
        creditLink = /^https?:\/\//i.test(creditUrl)
          ? ' <a href="' + esc(creditUrl) + '" target="_blank" rel="noopener noreferrer">' + esc(creditText) + '</a>'
          : ' ' + esc(creditText);
      }
      footerCredit.innerHTML = esc(site.footerCredit || '') + creditLink;
    }

    renderFooterFiling('footerIcp', site.footerIcp, site.footerIcpUrl || 'https://beian.miit.gov.cn/');
    renderFooterFiling('footerPolice', site.footerPolice, site.footerPoliceUrl || 'https://beian.mps.gov.cn/');

    var footerMeta = document.getElementById('footerMeta');
    if (footerMeta) {
      var hasFiling = Boolean(
        String(site.footerIcp || '').trim() || String(site.footerPolice || '').trim()
      );
      footerMeta.hidden = !hasFiling;
      var footerInner = footerMeta.parentElement;
      if (footerInner) footerInner.classList.toggle('footer-inner--solo', !hasFiling);
    }

    syncPageMeta();
  }

  /* ============ 初始化 ============ */
  switchView(viewFromHash(), { updateHash: false, scroll: false });
  syncPageMeta();

  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(scheduleGlassSync);
  }

  if (typeof window.ResizeObserver === 'function' && navLinks) {
    new ResizeObserver(scheduleGlassSync).observe(navLinks);
  }

  if (navGlass) {
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        navGlass.classList.remove('is-init');
        syncNavGlass();
      });
    });
  }

  var yearEl = document.getElementById('year');
  if (yearEl) yearEl.textContent = String(new Date().getFullYear());
})();

