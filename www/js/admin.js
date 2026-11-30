(function () {
  'use strict';

  var authLoading = document.getElementById('authLoading');
  var loginView = document.getElementById('loginView');
  var editorView = document.getElementById('editorView');
  var loginForm = document.getElementById('loginForm');
  var usernameInput = document.getElementById('username');
  var passwordInput = document.getElementById('password');
  var loginTotpInput = document.getElementById('totp');
  var totpField = document.getElementById('totpField');
  var loginError = document.getElementById('loginError');
  var saveBtn = document.getElementById('saveBtn');
  var logoutBtn = document.getElementById('logoutBtn');
  var saveStatus = document.getElementById('saveStatus');
  var tabs = document.getElementById('tabs');
  var editorPanel = document.getElementById('editorPanel');
  var toast = document.getElementById('toast');
  var toastTimer = null;

  var state = null;
  var account = null;
  var updateStatus = null;
  var updateCheck = null;
  var updatePolling = null;
  var currentTab = 'site';
  var loggedIn = false;
  var dirty = false;

  function markDirty() {
    if (loggedIn) dirty = true;
  }

  window.addEventListener('beforeunload', function (event) {
    if (!dirty) return;
    event.preventDefault();
    event.returnValue = '';
  });

  var MAX_IMAGE_BYTES = 5 * 1024 * 1024;

  var ICON_OPTIONS = [
    { value: 'github', label: 'GitHub' },
    { value: 'mail', label: '邮箱' },
    { value: 'rss', label: 'RSS' },
    { value: 'globe', label: '地球 / 网站' }
  ];

  var RUNTIME_SCRIPT_TEMPLATE = [
    '/* 站点运行时间：修改下面的建站日期即可 */',
    '(function () {',
    "  var START = new Date('2024-01-01T00:00:00+08:00');",
    "  var host = document.querySelector('.footer-brand') || document.querySelector('.footer');",
    '  if (!host) return;',
    '',
    "  var el = document.getElementById('siteRuntime');",
    '  if (!el) {',
    "    el = document.createElement('p');",
    "    el.id = 'siteRuntime';",
    "    el.className = 'footer-runtime';",
    '    host.appendChild(el);',
    '  }',
    '',
    '  function pad(value) {',
    "    return value < 10 ? '0' + value : String(value);",
    '  }',
    '',
    '  function tick() {',
    '    var seconds = Math.max(0, Math.floor((Date.now() - START.getTime()) / 1000));',
    '    var days = Math.floor(seconds / 86400);',
    '    var hours = Math.floor((seconds % 86400) / 3600);',
    '    var minutes = Math.floor((seconds % 3600) / 60);',
    "    el.textContent = '本站已运行 ' + days + ' 天 ' + pad(hours) + ' 小时 ' +",
    "      pad(minutes) + ' 分 ' + pad(seconds % 60) + ' 秒';",
    '  }',
    '',
    '  tick();',
    '  setInterval(tick, 1000);',
    '})();'
  ].join('\n');

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (char) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char];
    });
  }

  function showToast(message) {
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toast.classList.remove('show');
    }, 2400);
  }

  function setLoginError(message) {
    loginError.textContent = message || '';
    loginError.hidden = !message;
  }

  // 验证码框默认隐藏；账号密码通过且服务端提示需要 TOTP 时才显示。
  function showLoginTotpField(visible) {
    if (!totpField) return;
    totpField.hidden = !visible;
    if (!visible) loginTotpInput.value = '';
  }

  async function api(url, options) {
    options = options || {};
    var response = await fetch(url, {
      method: options.method || 'GET',
      headers: Object.assign({ 'Content-Type': 'application/json' }, options.headers || {}),
      body: options.body,
      cache: 'no-store'
    });
    var data = null;
    try {
      data = await response.json();
    } catch (err) {
      data = null;
    }
    if (!response.ok) {
      var error = new Error((data && data.error) || '请求失败');
      error.status = response.status;
      error.totpRequired = Boolean(data && data.totpRequired);
      throw error;
    }
    return data;
  }

  function getPath(object, path) {
    return path.split('.').reduce(function (value, key) {
      return value == null ? undefined : value[key];
    }, object);
  }

  function setPath(object, path, value) {
    var keys = path.split('.');
    var target = object;
    for (var i = 0; i < keys.length - 1; i += 1) {
      var key = keys[i];
      if (target[key] == null) {
        target[key] = /^\d+$/.test(keys[i + 1]) ? [] : {};
      }
      target = target[key];
    }
    target[keys[keys.length - 1]] = value;
  }

  function textField(label, path, value, options) {
    options = options || {};
    var hint = options.hint ? '<small>' + esc(options.hint) + '</small>' : '';
    var className = options.className ? ' class="' + esc(options.className) + '"' : '';
    var input;
    if (options.textarea) {
      var text = options.lines && Array.isArray(value) ? value.join('\n') : value;
      input = '<textarea' + className + ' data-path="' + esc(path) + '"' +
        (options.lines ? ' data-lines="true"' : '') +
        ' rows="' + (options.rows || 3) + '" placeholder="' +
        esc(options.placeholder || '') + '">' + esc(text) + '</textarea>';
    } else {
      input = '<input' + className + ' type="' + esc(options.type || 'text') + '" data-path="' + esc(path) + '" value="' +
        esc(value) + '" placeholder="' + esc(options.placeholder || '') + '">';
    }
    return '<label class="field"><span>' + esc(label) + '</span>' + input + hint + '</label>';
  }

  function imageField(label, path, value, options) {
    options = options || {};
    var hint = options.hint ? '<small>' + esc(options.hint) + '</small>' : '';
    var hasValue = Boolean(value);
    return '<div class="field image-field">' +
      '<span>' + esc(label) + '</span>' +
      '<div class="image-row">' +
        '<button type="button" class="image-preview-btn" data-upload-trigger="' + esc(path) + '" title="点击上传图片">' +
          '<img class="image-preview" alt=""' + (hasValue ? ' src="' + esc(value) + '"' : ' hidden') + '>' +
          '<span class="image-empty"' + (hasValue ? ' hidden' : '') + '>点击上传</span>' +
        '</button>' +
        '<div class="image-meta">' +
          '<input type="text" data-path="' + esc(path) + '" value="' + esc(value) + '" placeholder="' +
            esc(options.placeholder || '可上传图片或填写图片地址') + '">' +
          '<div class="btn-row">' +
            '<button type="button" class="btn ghost" data-upload-trigger="' + esc(path) + '">上传图片</button>' +
            '<button type="button" class="btn ghost" data-clear-image="' + esc(path) + '"' +
              (hasValue ? '' : ' hidden') + '>清除</button>' +
          '</div>' +
          hint +
        '</div>' +
      '</div>' +
      '<input type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/avif,image/svg+xml,image/x-icon" data-upload="' +
        esc(path) + '" hidden>' +
    '</div>';
  }

  function selectField(label, path, value, options) {
    var body = options.map(function (option) {
      return '<option value="' + esc(option.value) + '"' +
        (String(option.value) === String(value) ? ' selected' : '') + '>' +
        esc(option.label) + '</option>';
    }).join('');
    return '<label class="field"><span>' + esc(label) + '</span>' +
      '<select data-path="' + esc(path) + '">' + body + '</select></label>';
  }

  function toggleField(label, path, value, options) {
    options = options || {};
    var hint = options.hint ? '<small>' + esc(options.hint) + '</small>' : '';
    return '<label class="field checkbox-field">' +
      '<input type="checkbox" data-path="' + esc(path) + '" data-type="boolean"' +
        (value ? ' checked' : '') + '>' +
      '<span>' + esc(label) + '</span>' + hint +
    '</label>';
  }

  function itemCard(title, listPath, index, body) {
    return '<div class="item-card">' +
      '<div class="item-head">' +
        '<strong>' + esc(title) + ' #' + (index + 1) + '</strong>' +
        '<div class="item-tools">' +
          '<button type="button" class="mini" data-move="up" data-list="' + esc(listPath) + '" data-index="' + index + '" title="上移">↑</button>' +
          '<button type="button" class="mini" data-move="down" data-list="' + esc(listPath) + '" data-index="' + index + '" title="下移">↓</button>' +
          '<button type="button" class="mini danger" data-remove="' + esc(listPath) + '" data-index="' + index + '" title="删除">删除</button>' +
        '</div>' +
      '</div>' +
      body +
    '</div>';
  }

  function addButton(path, label) {
    return '<button type="button" class="btn add-btn" data-add="' + esc(path) + '">+ ' + esc(label) + '</button>';
  }

  function sectionHead(title, description) {
    return '<div class="section-head"><h2>' + esc(title) + '</h2><p>' + esc(description) + '</p></div>';
  }

  function renderSiteTab() {
    var s = state.site;
    return sectionHead('站点信息', '修改后点击右上角「保存更改」，刷新前台即可看到更新。') +
      '<div class="grid-2">' +
        imageField('站点 Logo', 'site.logo', s.logo, { hint: '支持 SVG / PNG 等图片，也可以直接填写 ./images/... 地址' }) +
        textField('Logo 替代文字', 'site.logoAlt', s.logoAlt) +
        textField('背景视频地址', 'site.backgroundVideo', s.backgroundVideo, { hint: '支持 mp4 / webm 直链' }) +
        textField('页脚文字', 'site.footerText', s.footerText, { hint: '{year} 会替换为当前年份' }) +
        textField('页脚说明', 'site.footerCredit', s.footerCredit) +
        textField('说明文字', 'site.footerCreditText', s.footerCreditText) +
        textField('说明链接', 'site.footerCreditUrl', s.footerCreditUrl) +
        textField('ICP 备案号', 'site.footerIcp', s.footerIcp, { hint: '例如 京ICP备12345678号-1；留空则隐藏' }) +
        textField('ICP 备案链接', 'site.footerIcpUrl', s.footerIcpUrl, { hint: '默认 https://beian.miit.gov.cn/' }) +
        textField('公安备案号', 'site.footerPolice', s.footerPolice, { hint: '例如 京公网安备11010502000000号；留空则隐藏' }) +
        textField('公安备案链接', 'site.footerPoliceUrl', s.footerPoliceUrl, { hint: '默认 https://beian.mps.gov.cn/' }) +
      '</div>' +
      '<div class="section-block">' +
        '<h3>页脚自定义 JS</h3>' +
        '<p class="hint">保存后通过 /footer.js 加载，在页脚渲染完成后执行，可以直接操作页面 DOM。请直接粘贴 JS 代码，不要包含 &lt;script&gt; 标签；受站点 CSP 限制，不能加载外部脚本或使用 eval。请只粘贴你信任的代码。</p>' +
        textField('JS 代码', 'site.footerScript', s.footerScript, {
          textarea: true,
          rows: 12,
          className: 'code-input',
          placeholder: "// 例如：document.querySelector('.footer').dataset.ready = '1';"
        }) +
        '<div class="btn-row"><button type="button" class="btn ghost" data-footer-template>填入运行时间模板</button></div>' +
      '</div>';
  }

  function renderSeoTab() {
    var s = state.site;
    var robotsOptions = [
      { value: 'index,follow', label: '允许收录并跟踪链接' },
      { value: 'noindex,follow', label: '不收录，但跟踪链接' },
      { value: 'index,nofollow', label: '收录，但不跟踪链接' },
      { value: 'noindex,nofollow', label: '不收录，也不跟踪链接' }
    ];
    var twitterOptions = [
      { value: 'summary', label: '摘要卡片' },
      { value: 'summary_large_image', label: '大图卡片' }
    ];

    return sectionHead('SEO 设置', '用于浏览器标签、搜索引擎收录和社交平台分享。') +
      '<div class="grid-2">' +
        textField('网站名称', 'site.name', s.name) +
        textField('页面标题', 'site.title', s.title, { hint: '建议 30 个字符以内' }) +
        textField('关键词', 'site.keywords', s.keywords, { hint: '用英文逗号分隔' }) +
        textField('作者', 'site.author', s.author) +
        textField('站点地址', 'site.url', s.url, { hint: '用于 canonical，例如 https://www.fintlink.cn' }) +
        selectField('搜索引擎收录', 'site.robots', s.robots, robotsOptions) +
        imageField('Favicon', 'site.favicon', s.favicon, { hint: '支持 svg / png / ico，建议使用正方形图片' }) +
        selectField('Twitter 卡片', 'site.twitterCard', s.twitterCard, twitterOptions) +
      '</div>' +
      '<div class="section-block">' +
        '<h3>多域名</h3>' +
        '<p class="hint">每行一个别名域名，不要带 https://、端口或路径。访问这些域名时会 301 跳转到上方「站点地址」的主域，后台也只在主域操作；留空表示不启用。</p>' +
        textField('别名域名', 'site.aliasHosts', s.aliasHosts, {
          textarea: true,
          lines: true,
          rows: 4,
          placeholder: 'fintlink.cn\nwww.example.com'
        }) +
      '</div>' +
      '<div class="section-block">' +
        '<h3>页面描述</h3><p class="hint">显示在搜索结果标题下方，建议 80 至 160 个字符。</p>' +
        textField('描述内容', 'site.description', s.description, { textarea: true, rows: 3 }) +
      '</div>' +
      '<div class="section-block">' +
        '<h3>社交分享</h3><p class="hint">留空的标题和描述会自动使用上方页面标题与描述。</p>' +
        '<div class="grid-2">' +
          textField('分享标题', 'site.ogTitle', s.ogTitle) +
          imageField('分享图片', 'site.ogImage', s.ogImage, { hint: '建议 1200×630，支持相对路径' }) +
        '</div>' +
        '<div class="mt">' +
          textField('分享描述', 'site.ogDescription', s.ogDescription, { textarea: true, rows: 2 }) +
        '</div>' +
      '</div>';
  }

  function normalizeAbout(about) {
    about = about && typeof about === 'object' ? about : {};
    return {
      enabled: about.enabled === true,
      title: about.title || '关于我们',
      intro: about.intro || '',
      paragraphs: Array.isArray(about.paragraphs) ? about.paragraphs : [],
      facts: Array.isArray(about.facts) ? about.facts : [],
      timeline: Array.isArray(about.timeline) ? about.timeline : []
    };
  }

  function renderProfileTab() {
    var p = state.profile;
    var socials = Array.isArray(p.socials) ? p.socials : [];

    var socialItems = socials.map(function (item, index) {
      return itemCard('社交图标', 'profile.socials', index,
        '<div class="grid-3">' +
          selectField('图标', 'profile.socials.' + index + '.icon', item.icon, ICON_OPTIONS) +
          textField('提示文字', 'profile.socials.' + index + '.label', item.label) +
          textField('链接', 'profile.socials.' + index + '.url', item.url) +
        '</div>'
      );
    }).join('');

    return sectionHead('个人资料', '首页头像、昵称、简介与社交图标都在这里配置。') +
      '<div class="grid-2">' +
        textField('顶部小标题', 'profile.eyebrow', p.eyebrow) +
        textField('昵称', 'profile.name', p.name) +
        textField('头像文字', 'profile.avatar', p.avatar, { hint: '没有头像图片时显示的文字或 emoji' }) +
        imageField('头像图片', 'profile.avatarImage', p.avatarImage, { hint: '支持上传或填写图片地址；留空则显示头像文字' }) +
        textField('副标题', 'profile.handle', p.handle) +
        textField('个人网址', 'profile.url', p.url) +
        textField('网址显示文字', 'profile.urlText', p.urlText) +
      '</div>' +
      '<div class="section-block">' +
        '<h3>个人简介</h3><p class="hint">支持换行，换行会在首页显示为分段。</p>' +
        textField('简介内容', 'profile.description', p.description, { textarea: true, rows: 4 }) +
      '</div>' +
      '<div class="section-block">' +
        '<h3>社交图标</h3><p class="hint">链接支持 https://、mailto: 等格式。</p>' +
        socialItems + addButton('profile.socials', '添加图标') +
      '</div>';
  }

  function renderAboutTab() {
    var a = normalizeAbout(state.about);
    var factItems = a.facts.map(function (item, index) {
      return itemCard('速览信息', 'about.facts', index,
        '<div class="grid-2">' +
          textField('名称', 'about.facts.' + index + '.label', item.label) +
          textField('内容', 'about.facts.' + index + '.value', item.value) +
        '</div>'
      );
    }).join('');
    var timelineItems = a.timeline.map(function (item, index) {
      return itemCard('时间线', 'about.timeline', index,
        '<div class="grid-2">' +
          textField('时间', 'about.timeline.' + index + '.date', item.date, { hint: '例如 2024 或 2024 年 1 月' }) +
          textField('标题', 'about.timeline.' + index + '.title', item.title) +
        '</div>' +
        '<div class="mt">' +
          textField('说明', 'about.timeline.' + index + '.desc', item.desc, { textarea: true, rows: 2 }) +
        '</div>'
      );
    }).join('');

    return sectionHead('关于我们', '显示在首页个人名片下方，可配置正文、速览信息与时间线。') +
      '<div class="grid-2">' +
        toggleField('显示关于区块', 'about.enabled', a.enabled, { hint: '关闭后前台隐藏整个关于区块' }) +
        textField('标题', 'about.title', a.title) +
      '</div>' +
      '<div class="section-block">' +
        '<h3>导语</h3><p class="hint">显示在标题下方，留空则隐藏。</p>' +
        textField('导语内容', 'about.intro', a.intro, { textarea: true, rows: 2 }) +
      '</div>' +
      '<div class="section-block">' +
        '<h3>正文</h3><p class="hint">每行一段，空行会被忽略；只支持纯文本，不支持 HTML。</p>' +
        textField('正文段落', 'about.paragraphs', a.paragraphs, {
          textarea: true,
          lines: true,
          rows: 6,
          placeholder: '第一段…\n第二段…'
        }) +
      '</div>' +
      '<div class="section-block">' +
        '<h3>速览信息</h3><p class="hint">以卡片形式展示建站时间、技术栈等信息。</p>' +
        (factItems || '<p class="empty-hint">还没有速览信息，添加一条吧。</p>') +
        addButton('about.facts', '添加速览信息') +
      '</div>' +
      '<div class="section-block">' +
        '<h3>时间线</h3><p class="hint">按时间顺序展示站点的重要节点。</p>' +
        (timelineItems || '<p class="empty-hint">还没有时间线节点，添加一条吧。</p>') +
        addButton('about.timeline', '添加时间线节点') +
      '</div>';
  }

  function renderSitesTab() {
    var sites = state.nav.sites;
    var items = sites.map(function (item, index) {
      return itemCard(item.name || '子站', 'nav.sites', index,
        '<div class="grid-2">' +
          textField('名称', 'nav.sites.' + index + '.name', item.name) +
          textField('图标', 'nav.sites.' + index + '.icon', item.icon, { hint: '一个 emoji' }) +
          textField('描述', 'nav.sites.' + index + '.desc', item.desc) +
          textField('链接', 'nav.sites.' + index + '.url', item.url, { hint: '站内可写 #blog，外部请写完整 https:// 地址' }) +
        '</div>'
      );
    }).join('');

    return sectionHead('站点导航', '这些卡片会显示在「站点导航」页面，可指向站内页面或其他子网站。') +
      (items || '<p class="empty-hint">还没有子站，添加一个吧。</p>') +
      addButton('nav.sites', '添加子站');
  }

  function renderToolsTab() {
    var tools = state.nav.tools;
    var items = tools.map(function (item, index) {
      return itemCard(item.name || '工具', 'nav.tools', index,
        '<div class="grid-2">' +
          textField('名称', 'nav.tools.' + index + '.name', item.name) +
          textField('图标', 'nav.tools.' + index + '.icon', item.icon, { hint: '一个 emoji' }) +
          textField('描述', 'nav.tools.' + index + '.desc', item.desc) +
          textField('链接', 'nav.tools.' + index + '.url', item.url, { hint: '支持站内 #home、#sites、#friends，或完整外链' }) +
        '</div>'
      );
    }).join('');

    return sectionHead('常用工具', '显示在导航栏「常用工具」下拉菜单和移动端菜单中。') +
      (items || '<p class="empty-hint">还没有工具，添加一个吧。</p>') +
      addButton('nav.tools', '添加工具');
  }

  function renderFriendsTab() {
    var friends = state.friends;
    var items = (friends.items || []).map(function (item, index) {
      return itemCard(item.name || '友链', 'friends.items', index,
        '<div class="grid-2">' +
          textField('名称', 'friends.items.' + index + '.name', item.name) +
          textField('图标', 'friends.items.' + index + '.icon', item.icon, { hint: '一个 emoji' }) +
          textField('描述', 'friends.items.' + index + '.desc', item.desc) +
          textField('链接', 'friends.items.' + index + '.url', item.url) +
        '</div>'
      );
    }).join('');

    return sectionHead('友情链接', '友情链接页面底部说明与友链卡片。') +
      '<div class="grid-2">' +
        textField('说明文字', 'friends.note', friends.note) +
        textField('联系邮箱', 'friends.email', friends.email) +
      '</div>' +
      '<div class="section-block">' +
        '<h3>友链列表</h3>' +
        (items || '<p class="empty-hint">还没有友链，添加一个吧。</p>') +
        addButton('friends.items', '添加友链') +
      '</div>';
  }

  function renderAccountTab() {
    if (!account) {
      return sectionHead('账号安全', '正在加载管理员账号信息…');
    }

    var status = account.totpEnabled ? '已启用' : '未启用';
    var secretBlock = account.totpEnabled
      ? '<p class="hint">TOTP 已启用，密钥与 otpauth 链接已隐藏。如需更换密钥，请使用下方「重新生成 TOTP 密钥」；重置会先停用 TOTP。</p>'
      : '<p class="hint">每次刷新后台都会生成新的待启用密钥，请以当前显示的密钥为准。在 Google Authenticator、Microsoft Authenticator 等 App 中手动添加密钥，或复制 otpauth 链接生成二维码。</p>' +
        '<div class="grid-2">' +
          '<label class="field"><span>TOTP 密钥</span><input id="totpSecret" readonly value="' + esc(account.totpSecret || '') + '"></label>' +
          '<label class="field"><span>otpauth 链接</span><input id="totpUri" readonly value="' + esc(account.otpauthUri || '') + '"></label>' +
        '</div>' +
        '<div class="btn-row">' +
          '<button type="button" class="btn ghost" data-copy="totpSecret">复制密钥</button>' +
          '<button type="button" class="btn ghost" data-copy="totpUri">复制链接</button>' +
        '</div>';

    var totpAction = account.totpEnabled
      ? '<div class="grid-2">' +
          '<label class="field"><span>当前密码</span><input id="totpPassword" type="password" autocomplete="current-password"></label>' +
          '<label class="field"><span>当前动态验证码</span><input id="totpCode" inputmode="numeric" maxlength="6" autocomplete="one-time-code" placeholder="6 位数字"></label>' +
        '</div>' +
        '<div class="btn-row"><button type="button" class="btn" data-account-action="reset-totp">重新生成 TOTP 密钥</button></div>' +
        '<p class="hint">重新生成后会停用 TOTP，需要使用新密钥重新启用。</p>'
      : '<div class="grid-2">' +
          '<label class="field"><span>当前密码</span><input id="totpPassword" type="password" autocomplete="current-password"></label>' +
          '<label class="field"><span>6 位动态验证码</span><input id="totpCode" inputmode="numeric" maxlength="6" autocomplete="one-time-code" placeholder="6 位数字"></label>' +
        '</div>' +
        '<div class="btn-row">' +
          '<button type="button" class="btn" data-account-action="reset-totp">重新生成密钥</button>' +
          '<button type="button" class="btn primary" data-account-action="enable-totp">启用 TOTP</button>' +
        '</div>' +
        '<p class="hint">重新生成密钥只需要当前密码；启用时还需要输入新密钥生成的 6 位验证码。</p>';

    return sectionHead('账号安全', '修改管理员账号与密码，并启用 TOTP 两步验证。') +
      '<div class="section-block">' +
        '<h3>管理员账号</h3>' +
        '<p class="hint">修改账号或密码需要验证当前密码；已启用 TOTP 时还需要输入当前验证码。</p>' +
        '<div class="grid-2">' +
          '<label class="field"><span>当前账号</span><input value="' + esc(account.username) + '" disabled></label>' +
          '<label class="field"><span>新账号</span><input id="accountUsername" value="' + esc(account.username) + '" autocomplete="username"></label>' +
          '<label class="field"><span>当前密码</span><input id="accountCurrentPassword" type="password" autocomplete="current-password"></label>' +
          '<label class="field"><span>新密码（留空则不修改）</span><input id="accountNewPassword" type="password" autocomplete="new-password"></label>' +
          '<label class="field"><span>确认新密码</span><input id="accountConfirm" type="password" autocomplete="new-password"></label>' +
          '<label class="field"><span>当前动态验证码（已启用时）</span><input id="accountTotp" inputmode="numeric" maxlength="6" autocomplete="one-time-code"></label>' +
        '</div>' +
        '<div class="btn-row"><button type="button" class="btn primary" data-account-action="save-credentials">保存账号设置</button></div>' +
      '</div>' +
      '<div class="section-block">' +
        '<h3>TOTP 两步验证 <span class="status-text">当前：' + status + '</span></h3>' +
        secretBlock +
        totpAction +
      '</div>';
  }

  function formatTime(value) {
    if (!value) return '';
    var date = new Date(value);
    if (isNaN(date.getTime())) return String(value);
    return date.toLocaleString('zh-CN', { hour12: false });
  }

  function renderUpdateTab() {
    var info = updateStatus;
    var check = updateCheck;
    var html = sectionHead('系统更新', '从 GitHub 检查并安装最新版本。更新前会自动备份，完成后自动滚动重启（内置 launcher / pm2 / systemd / 宝塔守护）。');

    if (!info) {
      return html + '<div class="update-card"><p>正在读取更新状态…</p></div>';
    }

    if (!info.enabled) {
      html += '<div class="update-card update-warn">' +
        '在线更新已关闭。移除环境变量 <code>ENABLE_UPDATER=0</code> 或设为 <code>1</code> 后重启服务即可恢复。' +
      '</div>';
    }

    html += '<div class="update-grid">' +
      '<div class="update-card"><span class="update-label">当前版本</span><strong class="update-version">v' + esc(info.currentVersion) + '</strong></div>' +
      '<div class="update-card"><span class="update-label">更新来源</span><strong class="update-version">' + esc(info.repo) + '</strong></div>' +
      '<div class="update-card"><span class="update-label">进程守护</span><strong class="update-version">' + esc(info.supervisor || (info.zeroDowntime ? '内置 launcher' : '未检测到')) + '</strong></div>' +
      '<div class="update-card"><span class="update-label">更新方式</span><strong class="update-version">' + (info.strategy === 'release' ? '蓝绿发布' : '就地覆盖') + '</strong></div>' +
      '<div class="update-card"><span class="update-label">零停机</span><strong class="update-version">' + (info.zeroDowntime ? '已启用' : '未启用') + '</strong></div>' +
      (info.release ? '<div class="update-card"><span class="update-label">当前版本目录</span><strong class="update-version">' + esc(info.release.id) + '</strong></div>' : '') +
    '</div>';

    if (info.strategy === 'release' && !info.releaseReady) {
      html += '<div class="update-card update-error">' +
        '当前为蓝绿发布模式，但服务不是通过 <code>launcher.js</code> 启动，无法切换版本。请改用 <code>node launcher.js</code> 启动后重试。' +
      '</div>';
    }

    if (!info.supervisor && !info.zeroDowntime) {
      html += '<p class="hint">未检测到 pm2 / systemd，也未启用内置 launcher，更新写入后不会自动重启，需要手动重启 Node 进程。设置 <code>UPDATE_ZERO_DOWNTIME=1</code> 或移除 <code>UPDATE_ZERO_DOWNTIME=0</code> 后可自动重启。</p>';
    } else if (info.zeroDowntime) {
      html += '<p class="hint">更新完成后由内置 launcher 先启动新 worker，再排空旧 worker，无需外部守护或手动重启。</p>';
    }

    html += '<div class="btn-row">' +
      '<button type="button" class="btn primary" data-update-action="check"' + (info.running ? ' disabled' : '') + '>检查更新</button>' +
      (check && check.htmlUrl ? '<a class="btn ghost" href="' + esc(check.htmlUrl) + '" target="_blank" rel="noopener">查看 Release ↗</a>' : '') +
    '</div>';

    if (info.running) {
      html += '<div class="update-card update-running">' +
        '<span class="loading-spinner" aria-hidden="true"></span> 正在更新，请勿关闭页面…' +
      '</div>';
    }

    if (check) {
      html += '<div class="section-block"><h3>最新版本</h3>' +
        '<p class="hint">' +
          esc(check.latestVersion ? ('v' + check.latestVersion) : check.latestShort) +
          ' · ' + esc(check.latestShort) +
          ' · 检查于 ' + esc(formatTime(check.checkedAt)) +
        '</p>';

      if (check.downgrade) {
        html += '<div class="update-card update-warn">远端版本（' +
          esc(check.latestVersion ? ('v' + check.latestVersion) : check.latestShort) +
          '）低于当前版本 v' + esc(check.currentVersion) + '，已阻止自动降级。请确认远端分支或 tag 是否正确。</div>';
      } else if (!check.hasUpdate) {
        html += '<div class="update-card update-ok">已是最新版本，无需更新。</div>';
      } else {
        var totalChanges = (check.changedCount || 0) + (check.deletedCount || 0);
        var fileList = '';
        var allFiles = (check.changed || []).concat(check.deleted || []);
        if (allFiles.length) {
          var shown = allFiles.slice(0, 50);
          var statusLabels = { added: '新增', modified: '修改', deleted: '删除' };
          fileList = '<details><summary>查看变化的文件（' + totalChanges + '）</summary>' +
            '<ul class="update-files">' +
              shown.map(function (file) {
                return '<li><code>' + esc(file.path) + '</code><span>' + esc(statusLabels[file.status] || file.status) + '</span></li>';
              }).join('') +
            '</ul>' +
            (totalChanges > shown.length ? '<p class="hint">仅显示前 ' + shown.length + ' 个，共 ' + totalChanges + ' 个。</p>' : '') +
          '</details>';
        }

        html += '<div class="update-card">' +
          '<p>发现 <strong>' + totalChanges + '</strong> 个文件有变化' +
            (check.deletedCount ? '（其中 ' + check.deletedCount + ' 个将被删除）' : '') + '。</p>' +
          fileList +
          (check.notes ? '<details open><summary>更新说明</summary><pre class="release-notes">' + esc(check.notes) + '</pre></details>' : '') +
        '</div>';

        if (info.enabled && info.releaseReady !== false) {
          html += '<div class="section-block"><h3>确认更新</h3>' +
            '<p class="hint">' +
              (info.strategy === 'release'
                ? '新版本会先构建到独立目录，校验通过后切换 current，旧版本保留可人工回切。'
                : '在线更新会以远端文件为准覆盖本地同名文件，并删除远端已移除、由更新器管理过的文件。') +
              '更新会执行远端代码，请重新输入当前密码' +
              (account && account.totpEnabled ? '和动态验证码' : '') + '确认。</p>' +
            '<div class="grid-2">' +
              '<label class="field"><span>当前密码</span><input id="updatePassword" type="password" autocomplete="current-password"></label>' +
              (account && account.totpEnabled
                ? '<label class="field"><span>动态验证码</span><input id="updateTotp" inputmode="numeric" maxlength="6" autocomplete="one-time-code" placeholder="6 位数字"></label>'
                : '') +
            '</div>' +
            '<div class="btn-row"><button type="button" class="btn primary" data-update-action="apply"' +
              (info.running ? ' disabled' : '') + '>立即更新到 ' + esc(check.latestVersion ? ('v' + check.latestVersion) : check.latestShort) + '</button></div>' +
          '</div>';
        }
      }
    }

    var last = info.last;
    if (last && last.state) {
      var labels = {
        done: '更新成功',
        failed: '更新失败',
        'restart-required': '已更新，等待重启',
        updating: '更新进行中'
      };
      var classes = {
        done: 'update-ok',
        failed: 'update-error',
        'restart-required': 'update-warn',
        updating: 'update-running'
      };
      html += '<div class="section-block"><h3>最近一次更新</h3>' +
        '<div class="update-card ' + (classes[last.state] || '') + '">' +
          '<p><strong>' + esc(labels[last.state] || last.state) + '</strong>' +
            (last.to ? '：v' + esc(last.from || '?') + ' → v' + esc(last.to) : '') + '</p>' +
          (last.files != null ? '<p class="hint">写入：' + esc(last.files) + ' 个文件' +
            (last.deletedFiles ? ' · 删除：' + esc(last.deletedFiles) + ' 个' : '') +
            ' · 操作人：' + esc(last.operator || '—') + '</p>' : '') +
          (last.message ? '<p class="hint">' + esc(last.message) + '</p>' : '') +
          '<p class="hint">' + esc(formatTime(last.finishedAt || last.startedAt)) + '</p>' +
        '</div>' +
      '</div>';
    }

    return html;
  }

  async function refreshUpdateStatus() {
    updateStatus = await api('/api/admin/update/status');
    if (updateStatus.running) startUpdatePolling();
    return updateStatus;
  }

  async function loadUpdateStatus() {
    try {
      await refreshUpdateStatus();
    } catch (error) {
      if (error.status === 401) {
        showLogin();
        showToast('登录已过期，请重新登录');
        return;
      }
    }
    if (currentTab === 'update') renderTab();
  }

  function stopUpdatePolling() {
    if (updatePolling) {
      clearInterval(updatePolling);
      updatePolling = null;
    }
  }

  function startUpdatePolling() {
    if (updatePolling) return;
    var failures = 0;
    updatePolling = setInterval(async function () {
      try {
        updateStatus = await api('/api/admin/update/status');
        failures = 0;
        if (!updateStatus.running) {
          stopUpdatePolling();
          updateCheck = null;
        }
        if (currentTab === 'update') renderTab();
      } catch (error) {
        if (error.status === 401) {
          stopUpdatePolling();
          showLogin();
          showToast('服务已重启，请重新登录');
          return;
        }
        failures += 1;
        if (failures >= 20) {
          stopUpdatePolling();
          showToast('无法获取更新状态，请刷新页面查看结果');
        }
      }
    }, 1500);
  }

  async function handleUpdateAction(action) {
    if (!updateStatus) return;

    if (action === 'check') {
      var checkButton = editorPanel.querySelector('[data-update-action="check"]');
      if (checkButton) {
        checkButton.disabled = true;
        checkButton.textContent = '检查中…';
      }
      try {
        updateCheck = await api('/api/admin/update/check', { method: 'POST', body: '{}' });
        await refreshUpdateStatus();
        showToast(updateCheck.hasUpdate ? '发现新版本' : '已是最新版本');
      } catch (error) {
        handleAccountError(error);
      } finally {
        if (currentTab === 'update') renderTab();
      }
      return;
    }

    if (action === 'apply') {
      if (!updateCheck || !updateCheck.hasUpdate) return;
      var password = inputValue('updatePassword');
      var totp = inputValue('updateTotp');
      if (!password) {
        showToast('请输入当前密码');
        return;
      }
      if (account && account.totpEnabled && !totp) {
        showToast('请输入动态验证码');
        return;
      }
      var target = updateCheck.latestVersion ? ('v' + updateCheck.latestVersion) : updateCheck.latestShort;
      if (!window.confirm('确定更新到 ' + target + ' 吗？更新后服务会短暂重启。')) return;

      try {
        await api('/api/admin/update/apply', {
          method: 'POST',
          body: JSON.stringify({
            password: password,
            totp: totp,
            commit: updateCheck.latestCommit,
            version: updateCheck.latestVersion
          })
        });
        updateStatus = Object.assign({}, updateStatus, { running: true });
        showToast('已开始更新，请稍候…');
        if (currentTab === 'update') renderTab();
        startUpdatePolling();
      } catch (error) {
        handleAccountError(error);
      }
    }
  }

  function renderTab() {
    if (!state) return;
    var renderers = {
      site: renderSiteTab,
      seo: renderSeoTab,
      profile: renderProfileTab,
      about: renderAboutTab,
      sites: renderSitesTab,
      tools: renderToolsTab,
      friends: renderFriendsTab,
      account: renderAccountTab,
      update: renderUpdateTab
    };
    editorPanel.innerHTML = (renderers[currentTab] || renderSiteTab)();
    bindInputs();
  }

  function refreshImageField(input) {
    var field = input.closest('.image-field');
    if (!field) return;
    var value = input.value.trim();
    var img = field.querySelector('.image-preview');
    var empty = field.querySelector('.image-empty');
    var clear = field.querySelector('[data-clear-image]');
    if (img) {
      if (value) {
        img.src = value;
        img.hidden = false;
      } else {
        img.removeAttribute('src');
        img.hidden = true;
      }
    }
    if (empty) {
      empty.textContent = value ? '无法加载' : '点击上传';
      empty.hidden = Boolean(value);
    }
    if (clear) clear.hidden = !value;
  }

  function bindInputs() {
    editorPanel.querySelectorAll('[data-path]').forEach(function (input) {
      var handler = function () {
        markDirty();
        var value = input.dataset.type === 'boolean' ? input.checked : input.value;
        if (input.dataset.lines === 'true') {
          value = value.split(/\r?\n/).map(function (line) {
            return line.trim();
          }).filter(Boolean);
        }
        setPath(state, input.dataset.path, value);
        if (input.closest('.image-field')) refreshImageField(input);
      };
      input.addEventListener('input', handler);
      input.addEventListener('change', handler);
    });

    editorPanel.querySelectorAll('.image-preview').forEach(function (img) {
      img.addEventListener('error', function () {
        img.hidden = true;
        var empty = img.parentNode.querySelector('.image-empty');
        if (empty) {
          empty.textContent = '无法加载';
          empty.hidden = false;
        }
      });
    });

    editorPanel.querySelectorAll('[data-upload]').forEach(function (input) {
      input.addEventListener('change', function () {
        var file = input.files && input.files[0];
        input.value = '';
        if (file) uploadImage(file, input.dataset.upload);
      });
    });
  }

  function setActiveTab(name) {
    tabs.querySelectorAll('.tab').forEach(function (tab) {
      tab.classList.toggle('active', tab.dataset.tab === name);
    });
  }

  // 切换栏目后新内容更短时，浏览器会把滚动位置强制夹回顶部，看起来像“跳动”。
  // 这里主动对齐到栏目顶部，保证切换后看到的是新栏目的标题而不是半截内容。
  function alignEditorTop() {
    var topbar = document.querySelector('.topbar');
    var offset = (topbar ? topbar.offsetHeight : 64) + 24;
    var delta = editorView.getBoundingClientRect().top - offset;
    if (delta < 0) {
      window.scrollBy(0, delta);
    }
  }

  function defaultItem(path) {
    switch (path) {
      case 'profile.socials':
        return { icon: 'globe', label: '网站', url: 'https://' };
      case 'about.facts':
        return { label: '新项目', value: '' };
      case 'about.timeline':
        return { date: String(new Date().getFullYear()), title: '新节点', desc: '' };
      case 'nav.sites':
        return { name: '新子站', desc: '', icon: '🌐', url: 'https://' };
      case 'nav.tools':
        return { name: '新工具', desc: '', icon: '🔗', url: 'https://' };
      case 'friends.items':
        return { name: '新友链', desc: '', icon: '🤝', url: 'https://' };
      default:
        return {};
    }
  }

  function setUploadBusy(path, busy) {
    editorPanel.querySelectorAll('[data-upload-trigger="' + path + '"]').forEach(function (button) {
      button.disabled = busy;
    });
    var button = editorPanel.querySelector('.image-meta [data-upload-trigger="' + path + '"]');
    if (button) button.textContent = busy ? '上传中…' : '上传图片';
  }

  async function uploadImage(file, path) {
    if (!state) return;
    if (file.size > MAX_IMAGE_BYTES) {
      showToast('图片不能超过 5 MB');
      return;
    }

    setUploadBusy(path, true);
    saveStatus.textContent = '上传中…';
    try {
      var response = await fetch('/api/admin/upload?name=' + encodeURIComponent(file.name || 'image'), {
        method: 'POST',
        headers: { 'Content-Type': file.type || 'application/octet-stream' },
        body: file,
        cache: 'no-store'
      });
      var data = null;
      try {
        data = await response.json();
      } catch (err) {
        data = null;
      }
      if (response.status === 401) {
        showLogin();
        showToast('登录已过期，请重新登录');
        return;
      }
      if (!response.ok) {
        throw new Error((data && data.error) || '上传失败');
      }
      setPath(state, path, data.url);
      markDirty();
      renderTab();
      saveStatus.textContent = '图片已上传，尚未保存';
      showToast('图片已上传，点击右上角「保存更改」生效');
    } catch (error) {
      setUploadBusy(path, false);
      saveStatus.textContent = '';
      showToast(error.message || '上传失败');
    }
  }

  function handleEditorClick(event) {
    var uploadTrigger = event.target.closest('[data-upload-trigger]');
    if (uploadTrigger) {
      var imageField = uploadTrigger.closest('.image-field');
      var fileInput = imageField && imageField.querySelector('[data-upload]');
      if (fileInput) fileInput.click();
      return;
    }

    var clearImage = event.target.closest('[data-clear-image]');
    if (clearImage) {
      if (!state) return;
      setPath(state, clearImage.dataset.clearImage, '');
      markDirty();
      renderTab();
      showToast('已清除图片地址，记得保存');
      return;
    }

    var templateButton = event.target.closest('[data-footer-template]');
    if (templateButton) {
      if (!state || !state.site) return;
      var currentScript = String(state.site.footerScript || '').trim();
      if (currentScript && currentScript !== RUNTIME_SCRIPT_TEMPLATE.trim() &&
          !window.confirm('当前已有页脚 JS，确定用运行时间模板覆盖吗？')) {
        return;
      }
      state.site.footerScript = RUNTIME_SCRIPT_TEMPLATE;
      markDirty();
      renderTab();
      showToast('已填入运行时间模板，修改建站日期后保存');
      return;
    }

    var accountAction = event.target.closest('[data-account-action]');
    if (accountAction) {
      handleAccountAction(accountAction.dataset.accountAction);
      return;
    }

    var updateAction = event.target.closest('[data-update-action]');
    if (updateAction) {
      handleUpdateAction(updateAction.dataset.updateAction);
      return;
    }

    var copyButton = event.target.closest('[data-copy]');
    if (copyButton) {
      copyField(copyButton.dataset.copy);
      return;
    }

    var add = event.target.closest('[data-add]');
    if (add) {
      var listPath = add.dataset.add;
      var list = getPath(state, listPath);
      if (Array.isArray(list)) {
        list.push(defaultItem(listPath));
        markDirty();
        renderTab();
        showToast('已添加一项，记得保存');
      }
      return;
    }

    var remove = event.target.closest('[data-remove]');
    if (remove) {
      var removePath = remove.dataset.remove;
      var removeList = getPath(state, removePath);
      var removeIndex = Number(remove.dataset.index);
      if (Array.isArray(removeList) && window.confirm('确定删除这一项吗？')) {
        removeList.splice(removeIndex, 1);
        markDirty();
        renderTab();
        showToast('已删除，记得保存');
      }
      return;
    }

    var move = event.target.closest('[data-move]');
    if (move) {
      var moveList = getPath(state, move.dataset.list);
      var index = Number(move.dataset.index);
      var next = move.dataset.move === 'up' ? index - 1 : index + 1;
      if (Array.isArray(moveList) && next >= 0 && next < moveList.length) {
        var temp = moveList[index];
        moveList[index] = moveList[next];
        moveList[next] = temp;
        markDirty();
        renderTab();
      }
    }
  }

  function inputValue(id) {
    var el = document.getElementById(id);
    return el ? el.value.trim() : '';
  }

  function copyField(id) {
    var el = document.getElementById(id);
    if (!el) return;
    var text = el.value;
    function done() {
      showToast('已复制');
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(function () {
        el.focus();
        el.select();
        try {
          document.execCommand('copy');
          done();
        } catch (err) {
          showToast('复制失败，请手动复制');
        }
      });
      return;
    }
    el.focus();
    el.select();
    try {
      document.execCommand('copy');
      done();
    } catch (err) {
      showToast('复制失败，请手动复制');
    }
  }

  function handleAccountError(error) {
    if (error.status === 401) {
      showLogin();
      showToast('登录已过期，请重新登录');
    } else {
      showToast(error.message || '操作失败');
    }
  }

  function applyAccountResponse(response) {
    account = Object.assign({}, account, response);
    delete account.ok;
    if (account.totpEnabled) {
      delete account.totpSecret;
      delete account.otpauthUri;
    }
  }

  async function handleAccountAction(action) {
    if (!account) return;

    if (action === 'save-credentials') {
      var username = inputValue('accountUsername');
      var currentPassword = inputValue('accountCurrentPassword');
      var newPassword = inputValue('accountNewPassword');
      var confirmPassword = inputValue('accountConfirm');
      var totp = inputValue('accountTotp');

      if (!currentPassword) {
        showToast('请输入当前密码');
        return;
      }
      if (newPassword && newPassword !== confirmPassword) {
        showToast('两次输入的新密码不一致');
        return;
      }
      if (newPassword && newPassword.length < 8) {
        showToast('新密码至少需要 8 位');
        return;
      }

      try {
        var result = await api('/api/admin/account', {
          method: 'PUT',
          body: JSON.stringify({
            username: username,
            currentPassword: currentPassword,
            newPassword: newPassword,
            totp: totp
          })
        });
        applyAccountResponse(result);
        renderTab();
        showToast('账号设置已保存');
      } catch (error) {
        handleAccountError(error);
      }
      return;
    }

    if (action === 'enable-totp' || action === 'reset-totp') {
      var password = inputValue('totpPassword');
      var code = inputValue('totpCode');
      var requiresCode = action === 'enable-totp' || account.totpEnabled;

      if (!password) {
        showToast('请输入当前密码');
        return;
      }
      if (requiresCode && !code) {
        showToast(account.totpEnabled ? '请输入当前动态验证码' : '请输入新密钥生成的 6 位验证码');
        return;
      }

      try {
        var response = await api(
          '/api/admin/account/totp/' + (action === 'enable-totp' ? 'enable' : 'reset'),
          { method: 'POST', body: JSON.stringify({ password: password, code: code }) }
        );
        applyAccountResponse(response);
        renderTab();
        showToast(
          action === 'enable-totp'
            ? 'TOTP 已启用，密钥已隐藏，下次登录需要输入验证码'
            : '已生成新的 TOTP 密钥，请重新添加并启用'
        );
      } catch (error) {
        handleAccountError(error);
      }
    }
  }

  async function handleLogin(event) {
    event.preventDefault();
    setLoginError('');
    var button = loginForm.querySelector('button[type="submit"]');
    button.disabled = true;
    button.textContent = '登录中…';
    try {
      await api('/api/login', {
        method: 'POST',
        body: JSON.stringify({
          username: usernameInput.value.trim(),
          password: passwordInput.value,
          totp: loginTotpInput.value.trim()
        })
      });
      passwordInput.value = '';
      showLoginTotpField(false);
      await openEditor();
      showToast('登录成功');
    } catch (error) {
      if (error.totpRequired) {
        showLoginTotpField(true);
        loginTotpInput.focus();
      }
      setLoginError(error.message || '登录失败');
    } finally {
      button.disabled = false;
      button.textContent = '登录';
    }
  }

  async function openEditor() {
    var results = await Promise.all([
      api('/api/admin/config'),
      api('/api/admin/account')
    ]);
    state = results[0];
    state.about = normalizeAbout(state.about);
    account = results[1];
    if (!account.totpEnabled) {
      try {
        // 未启用时，每次进入后台都轮换待配置密钥；失败时保留原密钥继续使用。
        account = await api('/api/admin/account/totp/refresh', { method: 'POST', body: '{}' });
      } catch (error) {
        showToast(error.message || '刷新 TOTP 密钥失败');
      }
    }
    updateCheck = null;
    loggedIn = true;
    dirty = false;
    authLoading.hidden = true;
    loginView.hidden = true;
    editorView.hidden = false;
    saveBtn.hidden = false;
    logoutBtn.hidden = false;
    saveStatus.textContent = '';
    setActiveTab(currentTab);
    renderTab();
    if (currentTab === 'update') loadUpdateStatus();
  }

  function showLogin() {
    loggedIn = false;
    dirty = false;
    state = null;
    account = null;
    updateStatus = null;
    updateCheck = null;
    stopUpdatePolling();
    authLoading.hidden = true;
    loginView.hidden = false;
    editorView.hidden = true;
    saveBtn.hidden = true;
    logoutBtn.hidden = true;
    saveStatus.textContent = '';
    showLoginTotpField(false);
    setLoginError('');
  }

  async function saveConfig() {
    if (!state) return;
    saveBtn.disabled = true;
    saveStatus.textContent = '保存中…';
    try {
      var result = await api('/api/admin/config', {
        method: 'PUT',
        body: JSON.stringify(state)
      });
      var time = result && result.savedAt ? new Date(result.savedAt) : new Date();
      var generated = !result || result.generated !== false;
      dirty = false;
      saveStatus.textContent = (generated ? '已生成 ' : '已保存 ') +
        time.toLocaleTimeString('zh-CN', { hour12: false });
      showToast(generated
        ? '配置已保存，静态页面已更新，刷新前台即可看到'
        : '配置已保存，静态页面生成失败，前台将按请求生成');
    } catch (error) {
      if (error.status === 401) {
        showLogin();
        showToast('登录已过期，请重新登录');
      } else {
        saveStatus.textContent = '';
        showToast(error.message || '保存失败');
      }
    } finally {
      saveBtn.disabled = false;
    }
  }

  async function handleLogout() {
    try {
      await api('/api/logout', { method: 'POST', body: '{}' });
      showLogin();
      showToast('已退出登录');
    } catch (error) {
      showToast(error.message || '退出失败，请重试');
    }
  }

  tabs.addEventListener('click', function (event) {
    var tab = event.target.closest('[data-tab]');
    if (!tab) return;
    currentTab = tab.dataset.tab;
    setActiveTab(currentTab);
    renderTab();
    alignEditorTop();
    if (currentTab === 'update') loadUpdateStatus();
  });

  editorPanel.addEventListener('click', handleEditorClick);
  loginForm.addEventListener('submit', handleLogin);
  logoutBtn.addEventListener('click', handleLogout);
  saveBtn.addEventListener('click', saveConfig);

  (async function boot() {
    try {
      var session = await api('/api/admin/session');
      if (session.loggedIn) {
        await openEditor();
      } else {
        showLogin();
      }
    } catch (error) {
      showLogin();
      setLoginError('无法连接后台服务：' + error.message);
    }
  })();
})();
