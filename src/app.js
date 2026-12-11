/* ===================================================
   Flow · 时间轴日记
   文字存 localStorage，照片存 IndexedDB
   =================================================== */

/* ---------------- 常量 ---------------- */

const DB_KEY   = 'tl_diary_v2';       // 不要改：改了等于清空用户已有记录
const RESCUE_SUFFIX = '_rescue';      // 读不出原件时的另存键
const OLD_KEY  = 'tl_diary_v1';
const DAY_START   = 6;    // 一天从早上 6 点算起，凌晨写的归前一天
const NIGHT_START = 18;   // 18 点后进入"夜晚"半页

/* 图片存储 */
const IMG_DB       = 'flow-diary';
const IMG_STORE    = 'imgs';
const IMG_MAX_EDGE = 1440;   // 长边压到这个尺寸内
const IMG_QUALITY  = 0.78;
const IMG_PER_ENTRY = 9;     // 单条记录最多几张图

const THEMES = [
  { k:'mint',     n:'薄荷',   c:'#5fc4a3' },
  { k:'sakura',   n:'樱花',   c:'#f18fb0' },
  { k:'lavender', n:'薰衣草', c:'#a78bdb' },
  { k:'sky',      n:'天青',   c:'#6fb6dd' },
  { k:'peach',    n:'蜜桃',   c:'#f59e76' },
  { k:'butter',   n:'奶油',   c:'#e5bb55' }
];

const PALETTE = [
  '#F7A8B8','#F8B195','#F7D794','#B8E0C8','#94D9C6','#9AD0EC',
  '#A9C0F5','#C3B1E1','#E2B4D8','#C8D9A6','#D6C3AC','#B7BDC9'
];

const EMOJIS = [
  '🌿','💼','📖','🏃','🍜','☁️','💭','🎧','🎨','✈️','🏠','🐱',
  '☕','🌙','☀️','🎬','🛒','💊','🎵','📝','💡','🎯','🌱','🔥',
  '🍀','🌸','⭐','💧','🌈','🧸','📷','🎮'
];

const DEFAULT_CATS = [
  { name:'日常', emoji:'🌿', color:'#B8E0C8' },
  { name:'工作', emoji:'💼', color:'#A9C0F5' },
  { name:'学习', emoji:'📖', color:'#F7D794' },
  { name:'运动', emoji:'🏃', color:'#9AD0EC' },
  { name:'吃饭', emoji:'🍜', color:'#F8B195' },
  { name:'休息', emoji:'☁️', color:'#C3B1E1' }
];

const WEEK    = ['星期日','星期一','星期二','星期三','星期四','星期五','星期六'];
const MONTHCN = ['一月','二月','三月','四月','五月','六月','七月','八月','九月','十月','十一月','十二月'];

/* ---------------- 状态 ---------------- */

let DB = { theme:'mint', cats:[], entries:[] };
let tlDate = '';
let calCursor = new Date();
let calSelected = '';
let currentPage = 'home';
let draft = { catId:null, images:[], editingId:null, removed:[] };
let editingCatId = null;
let pickEmoji = '🌿';
let pickColor = PALETTE[3];

/* ---------------- 小工具 ---------------- */

const $  = s => document.querySelector(s);
const pad = n => String(n).padStart(2,'0');
const uid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2,6);

function ymd(d){ return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate()); }
function parseYmd(s){ const p = s.split('-').map(Number); return new Date(p[0], p[1]-1, p[2]); }

function diaryDayOf(ts){
  const d = new Date(ts);
  if (d.getHours() < DAY_START) d.setDate(d.getDate()-1);
  return ymd(d);
}
function dayWindow(key){
  const s = parseYmd(key);
  s.setHours(DAY_START,0,0,0);
  return [s.getTime(), s.getTime()+86400000];
}
function hhmm(ts){ const d = new Date(ts); return pad(d.getHours())+':'+pad(d.getMinutes()); }
function todayKey(){ return diaryDayOf(Date.now()); }
function shiftDay(key, delta){
  const d = parseYmd(key); d.setDate(d.getDate()+delta); return ymd(d);
}
function esc(s){
  return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

/* ---------------- 图片 ---------------- */

/* 照片体积大，localStorage 只有 5MB，所以单独放 IndexedDB；
   记录里只留 {id,w,h} 三个字段，文本数据依然轻量。 */

let imgDBPromise = null;

function imgDB(){
  if (!imgDBPromise){
    imgDBPromise = new Promise((res, rej) => {
      if (!window.indexedDB) return rej(new Error('no-indexeddb'));
      const req = indexedDB.open(IMG_DB, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IMG_STORE)) db.createObjectStore(IMG_STORE);
      };
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
      req.onblocked = () => rej(new Error('blocked'));
    });
  }
  return imgDBPromise;
}

function imgTx(mode, fn){
  return imgDB().then(db => new Promise((res, rej) => {
    const tx = db.transaction(IMG_STORE, mode);
    const store = tx.objectStore(IMG_STORE);
    let out;
    try { out = fn(store); } catch(e){ rej(e); return; }
    tx.oncomplete = () => res(out && out.result !== undefined ? out.result : out);
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error);
  }));
}

const imgPut   = (id, blob) => imgTx('readwrite', s => s.put(blob, id));
const imgDel   = id => imgTx('readwrite', s => s.delete(id)).catch(() => {});
const imgClear = () => imgTx('readwrite', s => s.clear()).catch(() => {});
const imgGet   = id => imgTx('readonly',  s => s.get(id)).catch(() => null);

/* id -> Promise<objectURL>，同一张图只解码一次 */
const imgURLs = new Map();

function imgURL(id){
  if (!id) return Promise.resolve('');
  if (!imgURLs.has(id)){
    imgURLs.set(id, imgGet(id).then(blob => (blob ? URL.createObjectURL(blob) : '')).catch(() => ''));
  }
  return imgURLs.get(id);
}

function dropImgURL(id){
  const p = imgURLs.get(id);
  if (p) p.then(u => { if (u) URL.revokeObjectURL(u); }).catch(() => {});
  imgURLs.delete(id);
}

/** 把 DOM 里所有 [data-img] 补上真实地址 */
function paintImages(root){
  if (!root) return;
  root.querySelectorAll('[data-img]').forEach(el => {
    imgURL(el.dataset.img).then(u => {
      if (u && el.isConnected) el.src = u;
    });
  });
}

/** 解码（按 EXIF 方向）→ 缩放 → 转 JPEG */
async function compressImage(file){
  let src, w, h, close = null;

  if (window.createImageBitmap){
    try {
      src = await createImageBitmap(file, { imageOrientation:'from-image' });
      w = src.width; h = src.height;
      close = () => src.close && src.close();
    } catch(e){ src = null; }
  }

  if (!src){
    const url = URL.createObjectURL(file);
    try {
      src = await new Promise((res, rej) => {
        const im = new Image();
        im.onload = () => res(im);
        im.onerror = () => rej(new Error('decode'));
        im.src = url;
      });
      w = src.naturalWidth; h = src.naturalHeight;
    } finally { URL.revokeObjectURL(url); }
  }

  if (!w || !h) throw new Error('empty');

  const scale = Math.min(1, IMG_MAX_EDGE / Math.max(w, h));
  const tw = Math.max(1, Math.round(w * scale));
  const th = Math.max(1, Math.round(h * scale));

  const cv = document.createElement('canvas');
  cv.width = tw; cv.height = th;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, tw, th);
  ctx.drawImage(src, 0, 0, tw, th);
  if (close) close();

  const blob = await new Promise(res => cv.toBlob(res, 'image/jpeg', IMG_QUALITY));
  if (!blob) throw new Error('encode');
  return { blob, w: tw, h: th };
}

/* ---------------- 数据 ---------------- */

function catById(id){ return DB.cats.find(c => c.id === id); }
function catColor(id){ const c = catById(id); return c ? c.color : '#B7BDC9'; }
function catName(id){ const c = catById(id); return c ? c.name : '未分类'; }
function catEmoji(id){ const c = catById(id); return c ? c.emoji : '·'; }

function entriesOfDay(key){
  const [a,b] = dayWindow(key);
  return DB.entries.filter(e => e.ts >= a && e.ts < b).sort((x,y) => x.ts - y.ts);
}
function countByDay(){
  const m = {};
  DB.entries.forEach(e => { const k = diaryDayOf(e.ts); m[k] = (m[k]||0)+1; });
  return m;
}

function makeDefaultCats(){
  return DEFAULT_CATS.map(c => ({
    id: uid('c'), name: c.name, emoji: c.emoji, color: c.color
  }));
}

/* 加载状态：用于存储自检和救援，绝不影响正常使用 */
const LOAD = { hadRaw:false, rawBytes:0, parsed:false, err:'', readErr:'' };
let storageBroken = false;

function loadDB(){
  let raw = null;
  try { raw = localStorage.getItem(DB_KEY); }
  catch(e){ LOAD.readErr = (e && e.name) || 'blocked'; }

  if (raw){
    LOAD.hadRaw = true;
    LOAD.rawBytes = raw.length;
    try {
      const o = JSON.parse(raw);
      if (o && Array.isArray(o.entries)){
        DB = {
          theme:   THEMES.some(t => t.k === o.theme) ? o.theme : 'mint',
          cats:    Array.isArray(o.cats) && o.cats.length ? o.cats : makeDefaultCats(),
          // 老记录没有 images 字段，补成空数组即可，不改动原有内容
          entries: o.entries.map(e => (Array.isArray(e.images) ? e : Object.assign({}, e, { images: [] })))
        };
        LOAD.parsed = true;
        return;
      }
      LOAD.err = '结构不符，没有 entries';
    } catch(e){
      LOAD.err = 'JSON 解析失败';
    }
    /* 有原始数据但读不出来：保持空白显示，但绝不写回覆盖，
       原件留在 localStorage 里，等用户从「存储自检」下载救援 */
    DB = { theme:'mint', cats:makeDefaultCats(), entries:[] };
    return;
  }

  // 首次使用：尝试迁移旧版数据
  DB = { theme:'mint', cats:makeDefaultCats(), entries:[] };
  const old = migrateV1();
  if (old && old.cats.length){
    DB.cats = old.cats;
    DB.entries = old.entries;
  }
  saveDB();
}

/** 旧版（mood + tags）数据迁移到分类模型 */
function migrateV1(){
  let raw = null;
  try { raw = localStorage.getItem(OLD_KEY); } catch(e){ return null; }
  if (!raw) return null;

  let arr;
  try { arr = JSON.parse(raw); } catch(e){ return null; }
  if (!Array.isArray(arr) || !arr.length) return null;

  const MOOD_CN = {
    joy:['开心','😊'], calm:['平静','😌'], excited:['兴奋','🤩'], love:['幸福','🥰'],
    tired:['疲惫','😪'], sad:['低落','😔'], angry:['烦躁','😤'], anxious:['焦虑','😰']
  };
  const MOOD_COLOR = {
    joy:'#F7D794', calm:'#B8E0C8', excited:'#F8B195', love:'#F7A8B8',
    tired:'#C3B1E1', sad:'#9AD0EC', angry:'#D6C3AC', anxious:'#B7BDC9'
  };

  const byMood = {};
  arr.forEach(e => {
    const k = MOOD_CN[e.mood] ? e.mood : 'calm';
    if (!byMood[k]) byMood[k] = { id: uid('m'), name: MOOD_CN[k][0], emoji: MOOD_CN[k][1], color: MOOD_COLOR[k] };
  });

  const cats = Object.keys(byMood).map(k => byMood[k]);
  const entries = arr.map(e => ({
    id: e.id || uid('e'),
    ts: e.ts,
    catId: byMood[MOOD_CN[e.mood] ? e.mood : 'calm'].id,
    text: e.text || ''
  }));
  return { cats, entries };
}

/** 写盘。返回是否成功——调用方必须处理失败，不能假装存上了 */
function saveDB(){
  try {
    /* 启动时读不出原件（数据损坏）的话，先把原件挪到救援键再覆盖，
       否则这一写就把用户的旧记录彻底冲掉了 */
    if (LOAD.hadRaw && !LOAD.parsed && !LOAD.salvaged){
      try {
        const raw = localStorage.getItem(DB_KEY);
        if (raw) localStorage.setItem(DB_KEY + RESCUE_SUFFIX, raw);
        LOAD.salvaged = true;
      } catch(e){}
    }
    localStorage.setItem(DB_KEY, JSON.stringify(DB));
    storageBroken = false;
    hideStoreWarn();
    return true;
  } catch(e){
    storageBroken = true;
    showStoreWarn();
    return false;
  }
}

/* ---------------- 存储异常提示 ---------------- */

function showStoreWarn(){
  let el = document.getElementById('storeWarn');
  if (!el){
    el = document.createElement('div');
    el.id = 'storeWarn';
    el.className = 'store-warn';
    el.innerHTML = '<b>记录存不进这台设备</b>' +
      '<span>浏览器没给出可用的本地存储。可能是无痕/私密浏览，或系统清理了站点数据。点这里看原因</span>';
    el.addEventListener('click', () => {
      if (typeof openSettings === 'function') openSettings();
    });
    document.body.appendChild(el);
  }
  el.classList.add('show');
}

function hideStoreWarn(){
  const el = document.getElementById('storeWarn');
  if (el) el.classList.remove('show');
}

/* ---------------- 存储自检 ---------------- */

function storageProbe(){
  const r = { canWrite:false, err:'', keys:0, chars:0 };
  try {
    localStorage.setItem('__probe__', '1');
    localStorage.removeItem('__probe__');
    r.canWrite = true;
  } catch(e){
    r.err = (e && (e.name || e.message)) || 'blocked';
  }
  try {
    for (let i = 0; i < localStorage.length; i++){
      const k = localStorage.key(i);
      const v = localStorage.getItem(k) || '';
      r.chars += k.length + v.length;
      r.keys++;
    }
  } catch(e){}
  return r;
}

function fmtBytes(n){
  return n < 1024 ? n + ' 字节' : Math.round(n / 1024) + 'KB';
}

function renderStorageCheck(){
  const box = $('#storageCheck');
  if (!box) return;

  const p = storageProbe();
  const rows = [];

  rows.push(['本地存储可写', p.canWrite ? '正常' : '不可用（' + p.err + '）', p.canWrite]);

  /* 现场重读，不依赖启动时的快照，否则刚写的记录会显示成「没有」 */
  let raw = null, readErr = '';
  try { raw = localStorage.getItem(DB_KEY); }
  catch(e){ readErr = (e && e.name) || 'blocked'; }

  let badRaw = 0, badReason = '';
  try {
    const rescue = localStorage.getItem(DB_KEY + RESCUE_SUFFIX);
    if (rescue) badRaw = rescue.length;
  } catch(e){}

  if (raw){
    let parsedN = -1, parseErr = '';
    try {
      const o = JSON.parse(raw);
      if (o && Array.isArray(o.entries)) parsedN = o.entries.length;
      else parseErr = '结构不符';
    } catch(e){ parseErr = 'JSON 解析失败'; }

    if (parsedN >= 0){
      rows.push(['本机数据', parsedN + ' 条 · ' + fmtBytes(raw.length), true]);
      if (DB.entries.length !== parsedN){
        rows.push(['界面与存档', '不一致（界面 ' + DB.entries.length + ' 条，重开页面即可同步）', false]);
      }
    } else {
      rows.push(['本机数据', fmtBytes(raw.length) + ' 但读不出（' + parseErr + '）', false]);
    }
  } else {
    rows.push(['本机数据', readErr ? '读取被拒绝（' + readErr + '）' : '这台设备上还没有数据', !readErr]);
  }

  if (badRaw) rows.push(['损坏原件已另存', fmtBytes(badRaw) + '（可下载）', false]);

  let oldCount = 0;
  try {
    const o = JSON.parse(localStorage.getItem(OLD_KEY) || 'null');
    oldCount = Array.isArray(o) ? o.length : 0;
  } catch(e){}
  if (oldCount) rows.push(['旧版数据', oldCount + ' 条（可恢复）', false]);

  rows.push(['占用', p.keys + ' 个键 · 约 ' + fmtBytes(p.chars*2), p.chars < 3.5e6]);

  box.innerHTML = rows.map(([k, v, good]) =>
    '<div class="chk-row"><span>' + k + '</span><b class="' + (good ? 'ok' : 'bad') + '">' + esc(v) + '</b></div>'
  ).join('');

  const canDump = badRaw > 0 || (raw && !(function(){
    try { const o = JSON.parse(raw); return o && Array.isArray(o.entries); } catch(e){ return false; }
  })());
  $('#rawDump').hidden = !canDump;
  $('#retrySave').hidden = !storageBroken;
}

function applyTheme(){
  document.body.setAttribute('data-theme', DB.theme);
  const t = THEMES.find(x => x.k === DB.theme) || THEMES[0];
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', t.c);
}

/* ---------------- 提示 ---------------- */

let toastTimer = null;
function toast(msg){
  let el = document.querySelector('.toast');
  if (!el){ el = document.createElement('div'); el.className = 'toast'; document.body.appendChild(el); }
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 1800);
}

/* ===================================================
   首页
   =================================================== */

function renderHome(){
  const now = new Date();
  $('#homeDow').textContent = WEEK[now.getDay()];
  $('#homeDay').textContent = now.getDate();
  $('#homeMon').textContent = MONTHCN[now.getMonth()] + ' · ' + now.getFullYear();

  const h = now.getHours();
  let greet = '夜深了';
  if (h >= 5 && h < 11) greet = '早上好';
  else if (h >= 11 && h < 13) greet = '中午好';
  else if (h >= 13 && h < 18) greet = '下午好';
  else if (h >= 18 && h < 23) greet = '晚上好';
  $('#homeGreet').textContent = greet;

  const list = entriesOfDay(todayKey());
  $('#homeSub').textContent = list.length ? '今天已记下 ' + list.length + ' 个时刻' : '今天还没有记录';

  const box = $('#homeRecent');
  if (!list.length){
    box.innerHTML = '<div class="empty-mini">还没有时刻被留下<br>轻触上方按钮，写下第一件小事</div>';
    return;
  }
  box.innerHTML = list.slice(-4).reverse().map(e => {
    const n = (e.images || []).length;
    return '<button class="recent-item" data-id="' + e.id + '" style="--c:' + catColor(e.catId) + '">' +
      '<span class="ri-time">' + hhmm(e.ts) + '</span>' +
      '<span class="ri-text">' + esc(e.text || (n ? '（' + n + ' 张图片）' : '')) + '</span>' +
      '<span class="ri-tail">' +
        '<span class="ri-emoji">' + catEmoji(e.catId) + '</span>' +
        (n ? '<svg class="ri-cam" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3.4" y="6.4" width="17.2" height="12.4" rx="3"/><circle cx="12" cy="12.6" r="3.2"/><path d="M8.6 6.4l1.2-2h4.4l1.2 2"/></svg>' : '') +
      '</span>' +
    '</button>';
  }).join('');

  box.querySelectorAll('.recent-item').forEach(b => {
    b.addEventListener('click', () => openEntryEditor(b.dataset.id));
  });
}

/* ===================================================
   时间轴
   =================================================== */

const ICON_SUN  = '<svg class="tlb-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.2 5.2l1.6 1.6M17.2 17.2l1.6 1.6M18.8 5.2l-1.6 1.6M6.8 17.2l-1.6 1.6"/></svg>';
const ICON_MOON = '<svg class="tlb-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a6.8 6.8 0 0 0 10.5 10.5z"/></svg>';

function renderTimeline(){
  const d = parseYmd(tlDate);
  $('#tlDate').innerHTML = '<b>' + (d.getMonth()+1) + '月' + d.getDate() + '日</b><span>' + WEEK[d.getDay()] + '</span>';

  const isToday = tlDate === todayKey();
  $('#tlNext').disabled = isToday;

  const list = entriesOfDay(tlDate);
  const body = $('#tlBody');

  if (!list.length){
    body.innerHTML =
      '<div class="tl-empty">' +
        '<div class="te-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M6.5 3.5v17"/><circle cx="6.5" cy="8" r="2.1"/><circle cx="6.5" cy="16" r="2.1"/><path d="M11.5 8H19M11.5 16H19"/></svg></div>' +
        '<p>' + (isToday ? '这一天还没有留下痕迹' : '这一天是空白的') + '<br>' + (isToday ? '轻触「此刻」把它填满' : '翻回今天，记下此刻') + '</p>' +
        (isToday ? '<button class="te-btn" id="emptyAdd">记下第一件事</button>' : '') +
      '</div>';
    const b = $('#emptyAdd');
    if (b) b.onclick = openSheet;
    return;
  }

  const day = list.filter(e => { const h = new Date(e.ts).getHours(); return h >= DAY_START && h < NIGHT_START; });
  const night = list.filter(e => { const h = new Date(e.ts).getHours(); return h >= NIGHT_START || h < DAY_START; });

  body.innerHTML =
    buildBlock('day', '白天', '06:00 — 18:00', ICON_SUN, day, '白天') +
    buildBlock('night', '夜晚', '18:00 — 次日 06:00', ICON_MOON, night, '夜晚');

  body.querySelectorAll('.tl-edit').forEach(btn => {
    btn.addEventListener('click', ev => { ev.stopPropagation(); openEntryEditor(btn.dataset.id); });
  });
  body.querySelectorAll('.tl-del').forEach(btn => {
    btn.addEventListener('click', ev => { ev.stopPropagation(); deleteEntry(btn.dataset.id); });
  });

  // 点卡片正文进编辑，点图片看大图
  body.querySelectorAll('.tl-card').forEach(card => {
    card.addEventListener('click', ev => {
      const img = ev.target.closest('.tl-img');
      if (img){ openLightbox(img.dataset.img); return; }
      const more = ev.target.closest('.tl-img-more');
      if (more){ openLightbox(more.dataset.more); return; }
      if (ev.target.closest('.tl-act')) return;
      openEntryEditor(card.dataset.id);
    });
  });

  paintImages(body);
}

function buildBlock(kind, title, range, icon, list, word){
  let inner;
  if (!list.length){
    inner = '<div class="tl-item"><div class="tl-time">—</div>' +
      '<div class="tl-rail"><span class="tl-dot" style="background:transparent;box-shadow:none;border:1px solid currentColor;opacity:.3"></span></div>' +
      '<div class="tl-empty-line">' + word + '没有留下记录</div></div>';
  } else {
    inner = list.map(e => {
      const nextDay = kind === 'night' && new Date(e.ts).getHours() < DAY_START;
      const col = catColor(e.catId);
      const imgs = e.images || [];
      const shown = imgs.slice(0, 3);
      const rest = imgs.length - shown.length;

      return '<div class="tl-item">' +
        '<div class="tl-time">' + hhmm(e.ts) + (nextDay ? '<em>次日</em>' : '') + '</div>' +
        '<div class="tl-rail"><span class="tl-dot" style="background:' + col + '"></span></div>' +
        '<div class="tl-card" data-id="' + e.id + '" style="--c:' + col + '">' +
          '<div class="tl-acts">' +
            '<button class="tl-act tl-edit" data-id="' + e.id + '" aria-label="编辑">' +
              '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M16.4 4.6l3 3M4.8 19.2l.9-3.9L15.9 5.1a1.6 1.6 0 0 1 2.3 0l.7.7a1.6 1.6 0 0 1 0 2.3L8.7 18.3z"/></svg>' +
            '</button>' +
            '<button class="tl-act tl-del" data-id="' + e.id + '" aria-label="删除">' +
              '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M4 7h16M9 7V4.8h6V7M6.5 7l1 13h9l1-13"/></svg>' +
            '</button>' +
          '</div>' +
          '<div class="tl-cat"><i>' + catEmoji(e.catId) + '</i>' + esc(catName(e.catId)) + '</div>' +
          (e.text ? '<div class="tl-text">' + esc(e.text) + '</div>' : '') +
          (imgs.length
            ? '<div class="tl-imgs">' +
                shown.map(im => '<img class="tl-img" data-img="' + im.id + '" alt="">').join('') +
                (rest > 0 ? '<div class="tl-img-more" data-more="' + imgs[0].id + '">+' + rest + '</div>' : '') +
              '</div>'
            : '') +
        '</div>' +
      '</div>';
    }).join('');
  }
  return '<section class="tl-block is-' + kind + '">' +
      '<div class="tl-block-head">' + icon + '<b>' + title + '</b><span>' + range + '</span></div>' +
      '<div class="tl-items">' + inner + '</div>' +
    '</section>';
}

/* ===================================================
   日历
   =================================================== */

function renderCalendar(){
  const y = calCursor.getFullYear(), mo = calCursor.getMonth();
  $('#calTitle').textContent = y + '年' + (mo+1) + '月';

  const first = new Date(y, mo, 1);
  const lead = (first.getDay() + 6) % 7;
  const days = new Date(y, mo+1, 0).getDate();
  const todayK = todayKey();

  let html = '';
  for (let i = 0; i < lead; i++) html += '<div class="cal-cell is-blank"></div>';

  for (let dd = 1; dd <= days; dd++){
    const k = y + '-' + pad(mo+1) + '-' + pad(dd);
    const list = entriesOfDay(k);
    const cls = ['cal-cell'];
    if (list.length) cls.push('has-rec');
    if (k === todayK) cls.push('is-today');
    if (k === calSelected) cls.push('is-selected');

    let dots = '<div class="cc-dots"></div>';
    if (list.length){
      const seen = [];
      list.forEach(e => {
        const c = catColor(e.catId);
        if (seen.indexOf(c) === -1 && seen.length < 3) seen.push(c);
      });
      dots = '<div class="cc-dots">' + seen.map(c => '<span class="cc-dot" style="background:' + c + '"></span>').join('') + '</div>';
    }

    html += '<button class="' + cls.join(' ') + '" data-date="' + k + '">' +
              '<span class="cc-num">' + dd + '</span>' + dots +
            '</button>';
  }

  const grid = $('#calGrid');
  grid.innerHTML = html;
  grid.querySelectorAll('.cal-cell:not(.is-blank)').forEach(cell => {
    cell.addEventListener('click', () => { calSelected = cell.dataset.date; renderCalendar(); });
  });

  renderCalDetail();
}

function renderCalDetail(){
  const box = $('#calDetail');
  if (!calSelected){ box.innerHTML = ''; return; }

  const d = parseYmd(calSelected);
  const list = entriesOfDay(calSelected);
  const head = '<div class="cd-head"><b>' + (d.getMonth()+1) + '月' + d.getDate() + '日</b>' +
               '<span>' + WEEK[d.getDay()] + (list.length ? ' · ' + list.length + ' 条' : '') + '</span></div>';

  if (!list.length){
    box.innerHTML = head + '<div class="cd-empty">这一天没有记录</div>';
    return;
  }

  box.innerHTML = head + '<div class="cd-list">' + list.map(e => {
    const imgs = (e.images || []).slice(0, 4);
    return '<button class="cd-item" data-id="' + e.id + '" style="--c:' + catColor(e.catId) + '">' +
      '<div class="ci-time">' + hhmm(e.ts) + '</div>' +
      '<div>' +
        (e.text ? '<div class="ci-text">' + esc(e.text) + '</div>' : '') +
        (imgs.length
          ? '<div class="ci-imgs">' + imgs.map(im => '<img class="ci-img" data-img="' + im.id + '" alt="">').join('') + '</div>'
          : '') +
        '<div class="ci-cat">' + catEmoji(e.catId) + ' ' + esc(catName(e.catId)) + '</div>' +
      '</div>' +
    '</button>';
  }).join('') + '</div>';

  box.querySelectorAll('.cd-item').forEach(item => {
    item.addEventListener('click', ev => {
      const img = ev.target.closest('.ci-img');
      if (img){ openLightbox(img.dataset.img); return; }
      openEntryEditor(item.dataset.id);
    });
  });

  paintImages(box);
}

/* ===================================================
   回顾
   =================================================== */

function renderStats(){
  const box = $('#statsBody');

  if (!DB.entries.length){
    box.innerHTML =
      '<div class="empty-big"><b>还没有可以回顾的东西</b><p>记录几天之后，这里会长出<br>你的节奏、分类和习惯</p></div>' +
      '<div class="actions"><button class="act-btn" id="loadDemo"><span>载入示例数据</span><small>看看效果</small></button></div>';
    const b = $('#loadDemo');
    if (b) b.onclick = loadDemo;
    return;
  }

  const map = countByDay();
  const total = DB.entries.length;
  const days = Object.keys(map).length;

  let streak = 0, cur = todayKey();
  if (!map[cur]) cur = shiftDay(cur, -1);
  while (map[cur]) { streak++; cur = shiftDay(cur, -1); }

  // 分类分布
  const catCount = {};
  DB.entries.forEach(e => catCount[e.catId] = (catCount[e.catId]||0) + 1);
  const catList = DB.cats.filter(c => catCount[c.id]).sort((a,b) => catCount[b.id] - catCount[a.id]);
  const maxCat = catList.length ? Math.max.apply(null, catList.map(c => catCount[c.id])) : 1;

  // 时段分布
  const hours = new Array(24).fill(0);
  DB.entries.forEach(e => hours[new Date(e.ts).getHours()]++);
  const maxHour = Math.max.apply(null, hours);
  const peak = hours.indexOf(maxHour);
  const peakLabel = peak < 6 ? '凌晨' : peak < 11 ? '上午' : peak < 14 ? '中午' : peak < 18 ? '下午' : '晚上';

  // 本月热力
  const nowD = new Date();
  const y = nowD.getFullYear(), mo = nowD.getMonth();
  const first = new Date(y, mo, 1);
  const lead = (first.getDay() + 6) % 7;
  const daysIn = new Date(y, mo+1, 0).getDate();
  let heat = '';
  for (let i = 0; i < lead; i++) heat += '<div class="heat-cell" style="visibility:hidden"></div>';
  for (let dd = 1; dd <= daysIn; dd++){
    const k = y + '-' + pad(mo+1) + '-' + pad(dd);
    const n = map[k] || 0;
    const lv = n === 0 ? '' : n === 1 ? ' lv1' : n === 2 ? ' lv2' : n <= 4 ? ' lv3' : ' lv4';
    heat += '<div class="heat-cell' + lv + '"></div>';
  }

  box.innerHTML =
    '<div class="stat-row">' +
      '<div class="stat-card"><b>' + total + '</b><span>总记录</span></div>' +
      '<div class="stat-card"><b>' + days + '</b><span>记录天数</span></div>' +
      '<div class="stat-card accent"><b>' + streak + '</b><span>连续天数</span></div>' +
    '</div>' +

    '<div class="block">' +
      '<div class="block-head"><b>分类分布</b><span>共 ' + total + ' 条</span></div>' +
      '<div class="mood-dist">' +
        catList.map(c =>
          '<div class="mood-line">' +
            '<div class="ml-name"><i>' + c.emoji + '</i><span>' + esc(c.name) + '</span></div>' +
            '<div class="ml-track"><div class="ml-fill" style="width:' + (catCount[c.id]/maxCat*100) + '%;background:' + c.color + '"></div></div>' +
            '<div class="ml-num">' + catCount[c.id] + '</div>' +
          '</div>'
        ).join('') +
      '</div>' +
    '</div>' +

    '<div class="block">' +
      '<div class="block-head"><b>记录时刻</b><span>0 — 23 时</span></div>' +
      '<div class="hour-chart">' +
        hours.map((n,i) =>
          '<div class="hc-col' + (i < DAY_START || i >= NIGHT_START ? ' is-night' : '') + '">' +
            '<div class="hc-bar" style="height:' + (n ? Math.max(8, n/maxHour*100) : 0) + '%"></div>' +
          '</div>'
        ).join('') +
      '</div>' +
      '<div class="hour-axis">' + hours.map((_,i) => '<span>' + (i % 6 === 0 ? i : '') + '</span>').join('') + '</div>' +
      '<div class="hour-note">你最常在 <b>' + peakLabel + '</b> 记录，' +
        (peak < DAY_START || peak >= NIGHT_START ? '是个夜猫子。' : '白天更愿意动笔。') + '</div>' +
    '</div>' +

    '<div class="block">' +
      '<div class="block-head"><b>本月记录</b><span>' + y + '年' + (mo+1) + '月</span></div>' +
      '<div class="heat">' + heat + '</div>' +
      '<div class="heat-legend"><span>少</span>' +
        '<i></i><i class="l1"></i><i class="l2"></i><i class="l3"></i><i class="l4"></i>' +
        '<span>多</span></div>' +
    '</div>';
}

/* ===================================================
   记录面板
   =================================================== */

function renderCatRow(){
  const row = $('#catRow');
  if (!DB.cats.length){
    row.innerHTML = '<div class="hint" style="padding:4px 2px">还没有分类，去设置里建一个吧</div>';
    return;
  }
  if (!draft.catId || !catById(draft.catId)) draft.catId = DB.cats[0].id;

  row.innerHTML = DB.cats.map(c =>
    '<button class="cat-chip' + (c.id === draft.catId ? ' on' : '') + '" data-id="' + c.id + '">' +
      '<i>' + c.emoji + '</i>' + esc(c.name) +
    '</button>'
  ).join('');

  row.querySelectorAll('.cat-chip').forEach(btn => {
    const paint = (el, on) => { el.style.background = on ? catColor(el.dataset.id) : ''; };
    paint(btn, btn.classList.contains('on'));

    btn.addEventListener('click', () => {
      draft.catId = btn.dataset.id;
      row.querySelectorAll('.cat-chip').forEach(x => {
        const on = x === btn;
        x.classList.toggle('on', on);
        paint(x, on);
      });
    });
  });
}

function timeToTs(timeVal, baseDate){
  const p = (timeVal || '').split(':').map(Number);
  const h = p[0] || 0, mi = p[1] || 0;
  const b = baseDate || new Date();
  return new Date(b.getFullYear(), b.getMonth(), b.getDate(), h, mi, 0, 0).getTime();
}

/* --- 面板里的缩略图 --- */
function renderThumbs(){
  const box = $('#imgThumbs');
  box.innerHTML = draft.images.map(im =>
    '<div class="thumb">' +
      '<img data-img="' + im.id + '" alt="">' +
      '<button class="thumb-x" data-id="' + im.id + '" aria-label="移除图片">' +
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>' +
      '</button>' +
    '</div>'
  ).join('');

  paintImages(box);

  box.querySelectorAll('.thumb-x').forEach(b => {
    b.addEventListener('click', ev => {
      ev.stopPropagation();
      const id = b.dataset.id;
      draft.images = draft.images.filter(x => x.id !== id);
      draft.removed = (draft.removed || []).concat(id);
      renderThumbs();
    });
  });

  $('#imgAdd').style.display = draft.images.length >= IMG_PER_ENTRY ? 'none' : '';
}

async function addImages(files){
  const room = IMG_PER_ENTRY - draft.images.length;
  const picked = Array.prototype.slice.call(files)
    .filter(f => /^image\//.test(f.type || ''))
    .slice(0, Math.max(0, room));

  if (!picked.length){ toast(room <= 0 ? '一条记录最多 ' + IMG_PER_ENTRY + ' 张图' : '只支持图片文件'); return; }

  for (let i = 0; i < picked.length; i++){
    try {
      const out = await compressImage(picked[i]);
      const id = uid('i');
      await imgPut(id, out.blob);
      draft.images.push({ id: id, w: out.w, h: out.h });
      renderThumbs();
    } catch(e){
      toast('这张图读不出来，换一张试试');
    }
  }
}

function openSheet(){
  if (!DB.cats.length){
    toast('先在设置里新建一个分类');
    openSettings();
    return;
  }
  const now = new Date();
  draft = { catId:DB.cats[0].id, images:[], editingId:null, removed:[] };

  $('#sheetTime').value = pad(now.getHours()) + ':' + pad(now.getMinutes());
  $('#sheetDateLabel').textContent = '今天 · ' + (now.getMonth()+1) + '月' + now.getDate() + '日';
  $('#entryText').value = '';
  $('#saveLabel').textContent = '记下这一刻';
  $('#sheetDel').hidden = true;

  renderCatRow();
  renderThumbs();
  show('#sheetMask', '#sheet');
}

function openEntryEditor(id){
  const e = DB.entries.find(x => x.id === id);
  if (!e) return;
  if (!DB.cats.length){
    toast('先在设置里新建一个分类');
    openSettings();
    return;
  }

  const d = new Date(e.ts);
  draft = {
    catId: e.catId,
    images: (e.images || []).slice(),
    editingId: e.id,
    removed: []
  };

  $('#sheetTime').value = pad(d.getHours()) + ':' + pad(d.getMinutes());
  const sameDay = diaryDayOf(e.ts) === todayKey();
  $('#sheetDateLabel').textContent =
    (sameDay ? '今天' : (d.getMonth()+1) + '月' + d.getDate() + '日') +
    (d.getHours() < DAY_START ? ' · 记为前一天' : '');
  $('#entryText').value = e.text || '';
  $('#saveLabel').textContent = '保存修改';
  $('#sheetDel').hidden = false;

  renderCatRow();
  renderThumbs();
  show('#sheetMask', '#sheet');
}

function saveEntry(){
  const text = $('#entryText').value.trim();
  const images = draft.images.slice();

  if (!text && !images.length){
    toast('写点什么，或者加一张图');
    $('#entryText').focus();
    return;
  }

  const editing = draft.editingId ? DB.entries.find(e => e.id === draft.editingId) : null;
  // 编辑时以原记录的日期为基准，避免把过去的记录挪到今天
  const baseDate = editing ? new Date(editing.ts) : new Date();
  const ts = timeToTs($('#sheetTime').value, baseDate);

  if (editing){
    editing.ts = ts;
    editing.catId = draft.catId || editing.catId;
    editing.text = text;
    editing.images = images;
  } else {
    DB.entries.push({
      id: uid('e'),
      ts: ts,
      catId: draft.catId || (DB.cats[0] && DB.cats[0].id),
      text: text,
      images: images
    });
  }

  // 先落盘，成功了才清草稿、关面板——存不上时正文还留在输入框里
  if (!saveDB()){
    toast('没存上，正文还留在面板里');
    return;
  }

  // 只有点了保存才真正删除被移除的图片，关掉面板不会丢
  (draft.removed || []).forEach(imgId => { imgDel(imgId); dropImgURL(imgId); });
  draft = { catId:draft.catId, images:[], editingId:null, removed:[] };

  hide('#sheetMask', '#sheet');

  const key = diaryDayOf(ts);
  tlDate = key;
  calSelected = key;
  calCursor = parseYmd(key);

  refreshAll();

  toast(editing ? '已保存修改' : '已记下 · ' + hhmm(ts));
}

function deleteEntry(id){
  const e = DB.entries.find(x => x.id === id);
  if (!e) return;
  if (!confirm('删掉这条记录？')) return;

  (e.images || []).forEach(im => { imgDel(im.id); dropImgURL(im.id); });
  DB.entries = DB.entries.filter(x => x.id !== id);
  saveDB();
  refreshAll();
  toast('已删除');
}

function refreshAll(){
  renderHome();
  if (currentPage === 'timeline') renderTimeline();
  if (currentPage === 'calendar') renderCalendar();
  if (currentPage === 'stats') renderStats();
}

/* ---------------- 大图查看 ---------------- */

function openLightbox(id){
  if (!id) return;
  imgURL(id).then(u => {
    if (!u) return;
    const lb = $('#lightbox');
    $('#lightboxImg').src = u;
    lb.classList.add('show');
    lb.setAttribute('aria-hidden', 'false');
  });
}

function closeLightbox(){
  const lb = $('#lightbox');
  if (!lb.classList.contains('show')) return;
  lb.classList.remove('show');
  lb.setAttribute('aria-hidden', 'true');
  setTimeout(() => {
    if (!lb.classList.contains('show')) $('#lightboxImg').removeAttribute('src');
  }, 280);
}

/* ===================================================
   设置面板
   =================================================== */

function renderSettings(){
  $('#themeRow').innerHTML = THEMES.map(t =>
    '<button class="theme-dot' + (t.k === DB.theme ? ' on' : '') + '" data-t="' + t.k + '" aria-label="' + t.n + '">' +
      '<span style="background:' + t.c + '"></span>' +
    '</button>'
  ).join('');

  $('#themeRow').querySelectorAll('.theme-dot').forEach(b => {
    b.addEventListener('click', () => {
      DB.theme = b.dataset.t;
      saveDB();
      applyTheme();
      renderSettings();
      toast('已换成' + (THEMES.find(x => x.k === DB.theme) || {}).n);
    });
  });

  const cnt = {};
  DB.entries.forEach(e => cnt[e.catId] = (cnt[e.catId]||0)+1);

  $('#catManage').innerHTML = DB.cats.map(c =>
    '<button class="cm-row" data-id="' + c.id + '">' +
      '<span class="cm-color" style="background:' + c.color + '">' + c.emoji + '</span>' +
      '<span class="cm-name">' + esc(c.name) + '</span>' +
      '<span class="cm-count">' + (cnt[c.id] || 0) + ' 条</span>' +
      '<svg class="cm-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5l7 7-7 7"/></svg>' +
    '</button>'
  ).join('');

  $('#catManage').querySelectorAll('.cm-row').forEach(b => {
    b.addEventListener('click', () => openCatEditor(b.dataset.id));
  });

  const photos = DB.entries.reduce((a, e) => a + ((e.images || []).length), 0);
  $('#expSub').textContent = '共 ' + DB.entries.length + ' 条' + (photos ? ' · ' + photos + ' 张图' : '');
  $('#expZipSub').textContent = photos
    ? '含 ' + photos + ' 张照片原图'
    : 'Excel + 网页（暂无照片）';

  renderStorageCheck();
}

function openSettings(){
  renderSettings();
  show('#setMask', '#setPanel');
}

/* ---------------- 分类编辑 ---------------- */

function openCatEditor(id){
  editingCatId = id;
  const c = id ? catById(id) : null;

  $('#catPanelTitle').textContent = c ? '编辑分类' : '新建分类';
  $('#catName').value = c ? c.name : '';
  pickEmoji = c ? c.emoji : EMOJIS[0];
  pickColor = c ? c.color : PALETTE[Math.floor(Math.random()*PALETTE.length)];
  $('#catDelete').style.display = c ? '' : 'none';

  const eg = $('#emojiGrid');
  const list = EMOJIS.indexOf(pickEmoji) === -1 ? [pickEmoji].concat(EMOJIS) : EMOJIS;
  eg.innerHTML = list.map(e => '<button class="emoji-btn' + (e === pickEmoji ? ' on' : '') + '" data-e="' + e + '">' + e + '</button>').join('');
  eg.querySelectorAll('.emoji-btn').forEach(b => {
    b.addEventListener('click', () => {
      pickEmoji = b.dataset.e;
      eg.querySelectorAll('.emoji-btn').forEach(x => x.classList.toggle('on', x === b));
    });
  });

  const cg = $('#colorGrid');
  cg.innerHTML = PALETTE.map(col => '<button class="color-btn' + (col === pickColor ? ' on' : '') + '" data-c="' + col + '" style="background:' + col + '"></button>').join('');
  cg.querySelectorAll('.color-btn').forEach(b => {
    b.addEventListener('click', () => {
      pickColor = b.dataset.c;
      cg.querySelectorAll('.color-btn').forEach(x => x.classList.toggle('on', x === b));
    });
  });

  show('#catMask', '#catPanel');
  if (!c) setTimeout(() => $('#catName').focus(), 380);
}

function saveCat(){
  const name = $('#catName').value.trim();
  if (!name){ toast('给它起个名字'); $('#catName').focus(); return; }

  if (editingCatId){
    const c = catById(editingCatId);
    if (c){ c.name = name; c.emoji = pickEmoji; c.color = pickColor; }
  } else {
    DB.cats.push({ id: uid('c'), name: name, emoji: pickEmoji, color: pickColor });
  }
  saveDB();
  hide('#catMask', '#catPanel');
  renderSettings();
  renderHome();
  if (currentPage === 'timeline') renderTimeline();
  if (currentPage === 'calendar') renderCalendar();
  if (currentPage === 'stats') renderStats();
  toast('已保存');
}

function deleteCat(){
  if (!editingCatId) return;
  if (DB.cats.length <= 1){ toast('至少保留一个分类'); return; }

  const used = DB.entries.filter(e => e.catId === editingCatId).length;
  const fallback = DB.cats.find(c => c.id !== editingCatId);
  const msg = used
    ? '这个分类下有 ' + used + ' 条记录，删除后归到「' + fallback.name + '」。确定删除？'
    : '确定删除这个分类？';
  if (!confirm(msg)) return;

  DB.entries.forEach(e => { if (e.catId === editingCatId) e.catId = fallback.id; });
  DB.cats = DB.cats.filter(c => c.id !== editingCatId);
  if (draft.catId === editingCatId) draft.catId = fallback.id;

  saveDB();
  hide('#catMask', '#catPanel');
  renderSettings();
  renderHome();
  if (currentPage === 'timeline') renderTimeline();
  if (currentPage === 'calendar') renderCalendar();
  if (currentPage === 'stats') renderStats();
  toast('已删除');
}

/* ===================================================
   Excel 导出（零依赖生成 .xlsx）
   =================================================== */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++){
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf){
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function concatBytes(list){
  let len = 0;
  list.forEach(a => len += a.length);
  const out = new Uint8Array(len);
  let off = 0;
  list.forEach(a => { out.set(a, off); off += a.length; });
  return out;
}

/** 无压缩 ZIP（xlsx 允许 stored 方式）。content 可为字符串或 Uint8Array */
function zipStore(files){
  const enc = new TextEncoder();
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();

  const locals = [], centrals = [];
  let offset = 0;

  files.forEach(f => {
    const name = enc.encode(f.name);
    const data = f.data instanceof Uint8Array ? f.data : enc.encode(f.content);
    const crc = crc32(data);

    const lh = new Uint8Array(30 + name.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, name.length, true);
    lv.setUint16(28, 0, true);
    lh.set(name, 30);

    const ch = new Uint8Array(46 + name.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    ch.set(name, 46);

    locals.push(lh, data);
    centrals.push(ch);
    offset += lh.length + data.length;
  });

  const cdSize = centrals.reduce((a, c) => a + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  return concatBytes(locals.concat(centrals, [eocd]));
}

function colLetter(i){
  let s = '';
  let n = i + 1;
  while (n > 0){ const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

function xesc(s){
  return String(s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g,'');
}

function buildXlsx(rows){
  const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

  const sheetRows = rows.map((row, ri) => {
    const r = ri + 1;
    const cells = row.map((v, ci) =>
      '<c r="' + colLetter(ci) + r + '" s="' + (ri === 0 ? 1 : 2) + '" t="inlineStr"><is><t xml:space="preserve">' + xesc(v) + '</t></is></c>'
    ).join('');
    return '<row r="' + r + '">' + cells + '</row>';
  }).join('');

  const sheet =
    XML + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
      '<cols>' +
        '<col min="1" max="1" width="13" customWidth="1"/>' +
        '<col min="2" max="2" width="9" customWidth="1"/>' +
        '<col min="3" max="3" width="9" customWidth="1"/>' +
        '<col min="4" max="4" width="12" customWidth="1"/>' +
        '<col min="5" max="5" width="9" customWidth="1"/>' +
        '<col min="6" max="6" width="64" customWidth="1"/>' +
      '</cols>' +
      '<sheetData>' + sheetRows + '</sheetData>' +
    '</worksheet>';

  const styles =
    XML + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<fonts count="2">' +
        '<font><sz val="11"/><color theme="1"/><name val="Calibri"/></font>' +
        '<font><b/><sz val="11"/><color theme="1"/><name val="Calibri"/></font>' +
      '</fonts>' +
      '<fills count="3">' +
        '<fill><patternFill patternType="none"/></fill>' +
        '<fill><patternFill patternType="gray125"/></fill>' +
        '<fill><patternFill patternType="solid"><fgColor rgb="FFEAF7F1"/><bgColor indexed="64"/></patternFill></fill>' +
      '</fills>' +
      '<borders count="2"><border/>' +
        '<border><left style="thin"><color rgb="FFDDE7E2"/></left><right style="thin"><color rgb="FFDDE7E2"/></right>' +
        '<top style="thin"><color rgb="FFDDE7E2"/></top><bottom style="thin"><color rgb="FFDDE7E2"/></bottom></border>' +
      '</borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="3">' +
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
        '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' +
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>' +
      '</cellXfs>' +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
    '</styleSheet>';

  const wb =
    XML + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheets><sheet name="日记" sheetId="1" r:id="rId1"/></sheets></workbook>';

  const wbRels =
    XML + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    '</Relationships>';

  const rels =
    XML + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    '</Relationships>';

  const types =
    XML + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    '</Types>';

  return zipStore([
    { name:'[Content_Types].xml', content: types },
    { name:'_rels/.rels', content: rels },
    { name:'xl/workbook.xml', content: wb },
    { name:'xl/_rels/workbook.xml.rels', content: wbRels },
    { name:'xl/styles.xml', content: styles },
    { name:'xl/worksheets/sheet1.xml', content: sheet }
  ]);
}

function exportExcel(){
  if (!DB.entries.length){ toast('还没有记录可以导出'); return; }

  const rows = [['日期','星期','时间','分类','图片','内容']];
  DB.entries.slice().sort((a,b) => a.ts - b.ts).forEach(e => {
    const d = new Date(e.ts);
    const n = (e.images || []).length;
    rows.push([ ymd(d), WEEK[d.getDay()], hhmm(e.ts), catName(e.catId), n ? n + ' 张' : '', e.text ]);
  });

  const bytes = buildXlsx(rows);
  const blob = new Blob([bytes], { type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'Flow-' + ymd(new Date()) + '.xlsx';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 3000);
  toast('已导出 ' + DB.entries.length + ' 条');
}

/* ===================================================
   打包导出：Excel + 照片原图 + 可阅读的网页
   照片存在 IndexedDB 里，只写「3 张」导出等于没有，
   所以连原图一起塞进一个 zip
   =================================================== */

function downloadBlob(blob, filename){
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** 压缩后统一是 JPEG，这里留个口子给其他格式 */
function imgExt(blob){
  const t = (blob && blob.type) || '';
  if (t.indexOf('png') >= 0) return '.png';
  if (t.indexOf('webp') >= 0) return '.webp';
  return '.jpg';
}

function photoName(e, i, blob){
  const d = new Date(e.ts);
  return 'photos/' + ymd(d) + '_' + pad(d.getHours()) + '-' + pad(d.getMinutes()) +
         '_' + (i + 1) + imgExt(blob);
}

function buildBundleHtml(entries, photoMap){
  const days = {};
  entries.forEach(e => {
    const k = diaryDayOf(e.ts);
    (days[k] = days[k] || []).push(e);
  });
  const keys = Object.keys(days).sort().reverse();

  let photoTotal = 0;
  keys.forEach(k => days[k].forEach(e => { photoTotal += (photoMap[e.id] || []).length; }));

  const body = keys.map(k => {
    const list = days[k];
    return '<section class="day">' +
      '<h2>' + k + ' <em>' + list.length + ' 条</em></h2>' +
      list.map(e => {
        const imgs = (photoMap[e.id] || []).map(n => '<img src="' + n + '" alt="" loading="lazy">').join('');
        return '<article>' +
          '<div class="meta"><b>' + hhmm(e.ts) + '</b><span>' + esc(catName(e.catId)) + '</span></div>' +
          '<p>' + esc(e.text).replace(/\n/g, '<br>') + '</p>' +
          (imgs ? '<div class="imgs">' + imgs + '</div>' : '') +
        '</article>';
      }).join('') +
    '</section>';
  }).join('');

  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Flow 记录</title><style>' +
    'body{margin:0;padding:32px 20px 60px;background:#f6fbf9;color:#2f3a35;' +
      'font:15px/1.75 -apple-system,"PingFang SC","Microsoft YaHei",sans-serif}' +
    '.wrap{max-width:680px;margin:0 auto}' +
    'header{margin-bottom:28px;padding-bottom:18px;border-bottom:1px solid #dbeae2}' +
    'header h1{margin:0 0 6px;font-size:22px;letter-spacing:.04em}' +
    'header p{margin:0;color:#7c8c85;font-size:13px}' +
    '.day{margin-bottom:34px}' +
    '.day h2{margin:0 0 14px;font-size:14px;letter-spacing:.08em;color:#5c6f68}' +
    '.day h2 em{font-style:normal;font-weight:400;color:#9aaba3;font-size:12px;margin-left:6px}' +
    'article{background:#fff;border:1px solid #e3efe9;border-radius:14px;padding:14px 16px;margin-bottom:10px}' +
    '.meta{display:flex;gap:10px;align-items:baseline;margin-bottom:6px}' +
    '.meta b{font-size:13px;color:#3ba383;letter-spacing:.06em}' +
    '.meta span{font-size:12px;color:#8b9b94}' +
    'article p{margin:0;white-space:pre-wrap;word-break:break-word}' +
    '.imgs{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}' +
    '.imgs img{display:block;max-width:46%;max-height:220px;width:auto;height:auto;border-radius:10px;background:#eef5f1}' +
    'footer{margin-top:40px;padding-top:16px;border-top:1px solid #dbeae2;font-size:12px;color:#9aaba3;text-align:center}' +
    '@media print{body{background:#fff;padding:0}article{break-inside:avoid;border-color:#ddd}}' +
    '</style></head><body><div class="wrap">' +
    '<header><h1>Flow 记录</h1><p>共 ' + entries.length + ' 条记录 · ' + photoTotal + ' 张照片 · ' +
      ymd(new Date()) + ' 导出</p></header>' +
    body +
    '<footer>由 Flow 时间轴日记导出</footer>' +
    '</div></body></html>';
}

async function exportBundle(){
  const entries = DB.entries.slice().sort((a, b) => a.ts - b.ts);
  if (!entries.length){ toast('还没有记录'); return; }

  toast('正在打包照片…');

  const files = [];
  const photoMap = {};
  let missing = 0;

  for (const e of entries){
    const imgs = e.images || [];
    const names = [];
    for (let i = 0; i < imgs.length; i++){
      let blob = null;
      try { blob = await imgGet(imgs[i].id); } catch(err){}
      if (!blob){ missing++; continue; }
      const name = photoName(e, i, blob);
      files.push({ name: name, data: new Uint8Array(await blob.arrayBuffer()) });
      names.push(name);
    }
    if (names.length) photoMap[e.id] = names;
  }

  const rows = [['日期','星期','时间','分类','图片','内容']];
  entries.forEach(e => {
    const d = new Date(e.ts);
    rows.push([ ymd(d), WEEK[d.getDay()], hhmm(e.ts), catName(e.catId),
                (photoMap[e.id] || []).join('；'), e.text ]);
  });

  files.push({ name: 'records.xlsx', data: buildXlsx(rows) });
  files.push({ name: 'records.html', content: buildBundleHtml(entries, photoMap) });

  downloadBlob(new Blob([zipStore(files)], { type: 'application/zip' }),
               'Flow-' + ymd(new Date()) + '.zip');

  const n = files.length - 2;
  toast(n ? '已导出 ' + entries.length + ' 条 · ' + n + ' 张照片' : '已导出 ' + entries.length + ' 条（无照片）');
  if (missing) setTimeout(() => toast(missing + ' 张照片读取失败，已跳过'), 1900);
}

/* ===================================================
   导入：把导出的 Excel / CSV / 打包 zip 读回来
   ---------------------------------------------------
   换手机、换浏览器、站点数据被清掉之后，只有导入能把
   记录搬回来。三种文件都认：
     .xlsx  老版导出的表格（文字；图片只有「几张」）
     .csv   手机端 Excel 另存的文本（手机上最容易操作）
     .zip   新版「导出打包」，记录 + 照片原图一起回来
   =================================================== */

/* ---------------- 读 zip（只认 store / deflate） ---------------- */

async function inflateRaw(bytes){
  if (typeof DecompressionStream === 'undefined') throw new Error('这个浏览器不支持解压，请换 Chrome 或 Safari 新版');
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** 返回 Map<文件名, Uint8Array> */
async function readZip(buf){
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const len = u8.length;

  /* 从尾部找回目录：注释最长 64KB */
  let eocd = -1;
  for (let i = len - 22; i >= Math.max(0, len - 65557); i--){
    if (dv.getUint32(i, true) === 0x06054b50){ eocd = i; break; }
  }
  if (eocd < 0) throw new Error('这个文件不是有效的 zip');

  const count = dv.getUint16(eocd + 10, true);
  let off = dv.getUint32(eocd + 16, true);
  const dec = new TextDecoder('utf-8');
  const out = new Map();

  for (let n = 0; n < count; n++){
    if (off + 46 > len || dv.getUint32(off, true) !== 0x02014b50) break;

    const method   = dv.getUint16(off + 10, true);
    const csize    = dv.getUint32(off + 20, true);
    const nameLen  = dv.getUint16(off + 28, true);
    const extraLen = dv.getUint16(off + 30, true);
    const cmtLen   = dv.getUint16(off + 32, true);
    const lho      = dv.getUint32(off + 42, true);
    const name     = dec.decode(u8.subarray(off + 46, off + 46 + nameLen));

    if (!/\/$/.test(name) && lho + 30 <= len && dv.getUint32(lho, true) === 0x04034b50){
      const lnLen = dv.getUint16(lho + 26, true);
      const leLen = dv.getUint16(lho + 28, true);
      const start = lho + 30 + lnLen + leLen;
      const raw = u8.subarray(start, start + csize);
      let data = null;
      if (method === 0) data = raw;
      else if (method === 8) data = await inflateRaw(raw);
      if (data) out.set(name, data);
    }
    off += 46 + nameLen + extraLen + cmtLen;
  }
  return out;
}

/* ---------------- 读 xlsx ---------------- */

const XML_ENT = { amp:'&', lt:'<', gt:'>', quot:'"', apos:"'", nbsp:' ' };

function unxml(s){
  return String(s == null ? '' : s)
    .replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (m, g) => {
      if (g.charAt(0) === '#'){
        const code = (g.charAt(1) === 'x' || g.charAt(1) === 'X')
          ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10);
        return isNaN(code) ? m : String.fromCodePoint(code);
      }
      return XML_ENT[g] !== undefined ? XML_ENT[g] : m;
    })
    .replace(/_x000D_/gi, '');
}

/** <is><t>..</t></is> 或富文本 <r><t>..</t></r><r><t>..</t></r> 都拼起来 */
function xlsxText(frag){
  let s = '', m;
  const re = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
  while ((m = re.exec(frag))) s += unxml(m[1]);
  if (!s){
    const v = frag.match(/<v>([\s\S]*?)<\/v>/);
    if (v) s = unxml(v[1]);
  }
  return s;
}

function colIndex(letters){
  let n = 0;
  for (let i = 0; i < letters.length; i++) n = n * 26 + (letters.charCodeAt(i) - 64);
  return n - 1;
}

function parseSheetXml(xml, shared){
  const rows = [];
  const rowRe = /<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g;
  let rm;

  while ((rm = rowRe.exec(xml))){
    const body = rm[1] || '';
    const cells = [];
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cm;

    while ((cm = cellRe.exec(body))){
      const attrs = cm[1] || '';
      const inner = cm[2] || '';
      const ref = attrs.match(/\br="([A-Z]+)\d+"/);
      const tm  = attrs.match(/\bt="([^"]*)"/);
      const type = tm ? tm[1] : 'n';
      let val = '';

      if (type === 'inlineStr'){
        val = xlsxText(inner);
      } else {
        const vm = inner.match(/<v>([\s\S]*?)<\/v>/);
        const raw = vm ? vm[1] : '';
        val = type === 's' ? (shared[Number(raw)] || '') : unxml(raw);
      }

      const ci = ref ? colIndex(ref[1]) : cells.length;
      cells[ci] = val;
    }

    for (let i = 0; i < cells.length; i++) if (cells[i] === undefined) cells[i] = '';
    if (cells.length) rows.push(cells);
  }
  return rows;
}

async function readXlsxRows(bytes){
  const files = await readZip(bytes);
  const lower = new Map();
  files.forEach((v, k) => lower.set(k.toLowerCase(), v));
  const dec = new TextDecoder('utf-8');

  let shared = [];
  const ss = lower.get('xl/sharedstrings.xml');
  if (ss){
    const xml = dec.decode(ss);
    const re = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    let m;
    while ((m = re.exec(xml))) shared.push(xlsxText(m[1]));
  }

  const sheets = Array.from(lower.keys())
    .filter(k => /^xl\/worksheets\/[^/]*\.xml$/.test(k))
    .sort();
  const key = sheets.find(k => /sheet1\.xml$/.test(k)) || sheets[0];
  if (!key) throw new Error('这个 Excel 里没有工作表');

  return parseSheetXml(dec.decode(lower.get(key)), shared);
}

/* ---------------- 读 csv / tsv ---------------- */

function decodeText(buf){
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (u8[0] === 0xEF && u8[1] === 0xBB && u8[2] === 0xBF){
    return new TextDecoder('utf-8').decode(u8.subarray(3));
  }
  try { return new TextDecoder('utf-8', { fatal:true }).decode(u8); }
  catch(e){
    /* Windows 版 Excel 另存 CSV 默认是 GBK，这里兜住 */
    try { return new TextDecoder('gb18030').decode(u8); }
    catch(e2){ return new TextDecoder('utf-8').decode(u8); }
  }
}

function parseCsv(text){
  const firstLine = text.slice(0, text.indexOf('\n') < 0 ? text.length : text.indexOf('\n'));
  const sep = (firstLine.split('\t').length > firstLine.split(',').length) ? '\t' : ',';

  const rows = [];
  let row = [], cell = '', q = false;

  for (let i = 0; i < text.length; i++){
    const ch = text.charAt(i);
    if (q){
      if (ch === '"'){
        if (text.charAt(i + 1) === '"'){ cell += '"'; i++; }
        else q = false;
      } else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep){ row.push(cell); cell = ''; }
    else if (ch === '\n'){ row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell.length || row.length){ row.push(cell); rows.push(row); }
  return rows;
}

/* ---------------- 行 → 记录 ---------------- */

function findHeader(rows){
  const limit = Math.min(rows.length, 8);
  for (let i = 0; i < limit; i++){
    const r = (rows[i] || []).map(s => String(s).trim());
    const hasDate = r.some(c => /日期|date/i.test(c));
    const hasText = r.some(c => /内容|正文|text|content/i.test(c));
    if (hasDate && hasText){
      const map = { date:-1, time:-1, cat:-1, text:-1, img:-1 };
      r.forEach((c, j) => {
        if (map.date < 0 && /日期|date/i.test(c)) map.date = j;
        else if (map.time < 0 && /时间|time/i.test(c)) map.time = j;
        else if (map.cat < 0 && /分类|标签|心情|categor|mood|tag/i.test(c)) map.cat = j;
        else if (map.img < 0 && /图片|照片|image|photo|附件/i.test(c)) map.img = j;
        else if (map.text < 0 && /内容|正文|text|content/i.test(c)) map.text = j;
      });
      if (map.text < 0) map.text = r.length - 1;
      return { hi:i, map };
    }
  }
  /* 没有表头就按导出顺序猜：日期/星期/时间/分类/图片/内容 */
  const wide = (rows[0] || []).length >= 5;
  return {
    hi: -1,
    map: wide
      ? { date:0, time:2, cat:3, img:4, text:5 }
      : { date:0, time:-1, cat:-1, img:-1, text:(rows[0] || []).length - 1 }
  };
}

/** Excel 被重新保存后，日期会变成序列号（1900 起算） */
function parseDateCell(v){
  const s = String(v == null ? '' : v).trim();
  if (!s) return null;

  if (/^\d+(\.\d+)?$/.test(s)){
    const n = Number(s);
    if (n > 1000 && n < 80000){
      const d = new Date(Math.round((n - 25569) * 86400000));
      return { y:d.getUTCFullYear(), m:d.getUTCMonth() + 1, d:d.getUTCDate(), frac:n - Math.floor(n) };
    }
    return null;
  }

  const m = s.match(/(\d{4})\s*[-/年.]\s*(\d{1,2})\s*[-/月.]\s*(\d{1,2})/);
  if (m) return { y:+m[1], m:+m[2], d:+m[3], frac:0 };

  const d2 = new Date(s);
  if (!isNaN(d2.getTime())) return { y:d2.getFullYear(), m:d2.getMonth() + 1, d:d2.getDate(), frac:0 };
  return null;
}

function parseTimeCell(v, fracFallback){
  const s = String(v == null ? '' : v).trim();
  let hh = NaN, mm = 0;

  const m = s.match(/(\d{1,2})\s*[:：时]\s*(\d{1,2})?/);
  if (m){ hh = +m[1]; mm = m[2] ? +m[2] : 0; }
  else if (/^\d+(\.\d+)?$/.test(s)){
    const n = Number(s);
    if (n >= 0 && n < 1){ const t = Math.round(n * 1440); hh = Math.floor(t / 60); mm = t % 60; }
  } else if (fracFallback){
    const t = Math.round(fracFallback * 1440); hh = Math.floor(t / 60); mm = t % 60;
  }

  /* 原表格没写时间就给中午，至少当天顺序还算合理 */
  if (!isFinite(hh) || hh < 0 || hh > 23){ hh = 12; mm = 0; }
  if (mm < 0 || mm > 59) mm = 0;
  return { h:hh, m:mm };
}

/** 图片列里可能是 "photos/a.jpg；photos/b.jpg"，也可能只是 "3 张" */
function splitImgNames(v){
  return String(v == null ? '' : v)
    .split(/[；;，,\n]+/)
    .map(s => s.trim())
    .filter(s => /\.(jpe?g|png|webp|gif|heic)$/i.test(s) && s.indexOf('/') > 0);
}

function rowsToRecords(rows){
  const { hi, map } = findHeader(rows);
  const out = [];

  for (let i = hi + 1; i < rows.length; i++){
    const row = rows[i];
    if (!row || !row.length) continue;
    const get = k => (map[k] >= 0 && row[map[k]] != null ? String(row[map[k]]).trim() : '');

    const text = get('text');
    const imgs = splitImgNames(get('img'));
    if (!text && !imgs.length) continue;

    const dv = parseDateCell(get('date'));
    if (!dv) continue;                       // 没有日期没法定位，跳过
    if (dv.m < 1 || dv.m > 12 || dv.d < 1 || dv.d > 31) continue;

    const tm = parseTimeCell(get('time'), dv.frac);
    const ts = new Date(dv.y, dv.m - 1, dv.d, tm.h, tm.m, 0, 0).getTime();
    if (!isFinite(ts)) continue;

    out.push({ ts:ts, cat:get('cat'), text:text, imgs:imgs });
  }
  return out;
}

/* ---------------- 文件 → 待导入清单 ---------------- */

async function parseImportFile(file){
  const buf = await file.arrayBuffer();
  const name = (file.name || '').toLowerCase();
  let rows = [], zipFiles = null, kind = '';

  if (/\.zip$/.test(name) || file.type === 'application/zip'){
    zipFiles = await readZip(buf);
    const lower = new Map();
    zipFiles.forEach((v, k) => lower.set(k.toLowerCase(), v));
    const keys = Array.from(lower.keys());
    const key = keys.find(k => /(^|\/)records\.xlsx$/.test(k))
             || keys.find(k => /\.xlsx$/.test(k) && !/^__macosx\//.test(k));
    if (!key) throw new Error('压缩包里没找到 records.xlsx');
    rows = await readXlsxRows(lower.get(key));
    kind = 'zip';
  } else if (/\.(csv|txt|tsv)$/.test(name) || /text\//.test(file.type || '')){
    rows = parseCsv(decodeText(buf));
    kind = 'csv';
  } else {
    rows = await readXlsxRows(buf);
    kind = 'xlsx';
  }
  return { rows:rows, zipFiles:zipFiles, kind:kind };
}

function mimeOfName(n){
  const s = String(n).toLowerCase();
  if (/\.png$/.test(s)) return 'image/png';
  if (/\.webp$/.test(s)) return 'image/webp';
  if (/\.gif$/.test(s)) return 'image/gif';
  if (/\.heic$/.test(s)) return 'image/heic';
  return 'image/jpeg';
}

async function blobSize(blob){
  try {
    if (window.createImageBitmap){
      const bm = await createImageBitmap(blob);
      const d = { w:bm.width, h:bm.height };
      if (bm.close) bm.close();
      return d;
    }
  } catch(e){}
  return { w:0, h:0 };
}

let pendingImport = null;

async function handleImportFile(file){
  /* 小文件几乎瞬间读完，别让 toast 闪一下盖住面板按钮 */
  const tid = setTimeout(() => toast('正在读文件…'), 700);
  try {
    const parsed = await parseImportFile(file);
    const recs = rowsToRecords(parsed.rows);
    if (!recs.length){
      toast('这个文件里没读到记录，确认是 Flow 导出的表格吗');
      return;
    }

    const seen = new Set(DB.entries.map(e => e.ts + '|' + e.text));
    const fresh = [];
    let dup = 0;
    recs.forEach(r => {
      const k = r.ts + '|' + r.text;
      if (seen.has(k)){ dup++; return; }
      seen.add(k);
      fresh.push(r);
    });

    let photos = 0;
    fresh.forEach(r => r.imgs.forEach(n => {
      if (parsed.zipFiles && parsed.zipFiles.get(n)) photos++;
    }));

    pendingImport = {
      fresh:fresh, dup:dup, total:recs.length,
      zipFiles:parsed.zipFiles, kind:parsed.kind, photos:photos
    };
    renderImportPreview();
    show('#impMask', '#impPanel');
  } catch(err){
    toast('读不出来：' + ((err && err.message) || '文件格式不支持'));
  } finally {
    clearTimeout(tid);
  }
}

function renderImportPreview(){
  const p = pendingImport;
  if (!p) return;

  const rows = [];
  rows.push(['文件里的记录', p.total + ' 条', true]);
  rows.push(['新增', p.fresh.length + ' 条', p.fresh.length > 0]);
  if (p.dup) rows.push(['已存在，跳过', p.dup + ' 条', true]);
  if (p.photos) rows.push(['照片', p.photos + ' 张（原图）', true]);

  $('#impSummary').innerHTML = rows.map(([k, v, good]) =>
    '<div class="chk-row"><span>' + k + '</span><b class="' + (good ? 'ok' : 'bad') + '">' + esc(v) + '</b></div>'
  ).join('');

  let hint = '';
  if (p.kind === 'xlsx' || p.kind === 'csv'){
    hint = p.photos
      ? ''
      : '表格里只有「几张图」这个数字，照片本身要靠「导出打包」的 zip 才能带回。这次导入的是纯文字记录。';
  } else {
    hint = p.photos
      ? '记录和照片原图都从压缩包里读到了。'
      : '压缩包里没找到对应的照片文件，这次只导入文字。';
  }
  if (p.dup) hint += ' 时间与内容都相同的记录会自动跳过，重复导入不会产生副本。';

  $('#impHint').textContent = hint;
  $('#impOk').disabled = p.fresh.length === 0;
  $('#impOk').textContent = p.fresh.length ? '开始导入' : '没有可导入的记录';
}

async function applyImport(){
  const p = pendingImport;
  if (!p || !p.fresh.length) return;

  const btn = $('#impOk');
  btn.disabled = true;

  const catIdByName = {};
  DB.cats.forEach(c => { catIdByName[c.name] = c.id; });
  let newCats = 0;

  function catFor(raw){
    const nm = String(raw || '').trim() || '未分类';
    if (catIdByName[nm]) return catIdByName[nm];
    const c = {
      id: uid('c'), name: nm,
      emoji: '📝',
      color: PALETTE[DB.cats.length % PALETTE.length]
    };
    DB.cats.push(c);
    catIdByName[nm] = c.id;
    newCats++;
    return c.id;
  }

  let done = 0, photoDone = 0;

  for (const r of p.fresh){
    const imgs = [];
    for (const nm of r.imgs){
      const bytes = p.zipFiles && p.zipFiles.get(nm);
      if (!bytes) continue;
      const id = uid('i');
      try {
        await imgPut(id, new Blob([bytes], { type:mimeOfName(nm) }));
      } catch(e){ continue; }
      const dim = await blobSize(new Blob([bytes], { type:mimeOfName(nm) }));
      imgs.push({ id:id, w:dim.w, h:dim.h });
      photoDone++;
    }

    DB.entries.push({
      id: uid('d'),
      ts: r.ts,
      catId: catFor(r.cat),
      text: r.text,
      images: imgs
    });

    done++;
    if (done % 5 === 0) btn.textContent = '导入中 ' + done + '/' + p.fresh.length;
  }

  DB.entries.sort((a, b) => a.ts - b.ts);

  const ok = saveDB();
  pendingImport = null;
  btn.textContent = '开始导入';
  btn.disabled = false;

  hide('#impMask', '#impPanel');
  renderSettings();
  refreshAll();

  let msg = '已导入 ' + done + ' 条' + (photoDone ? ' · ' + photoDone + ' 张照片' : '');
  if (p.dup) msg += '，跳过 ' + p.dup + ' 条重复';
  if (newCats) msg += '，新建 ' + newCats + ' 个分类';
  toast(msg);

  if (!ok){
    setTimeout(() => toast('注意：这批记录没写进本机存储，关掉页面就没了，请看存储自检'), 2200);
  }
}

/* ===================================================
   示例数据
   =================================================== */

function loadDemo(){
  const samples = [
    ['早上被闹钟叫醒三次，最后是窗外的光把我叫起来的。', 5, 7, 12],
    ['通勤路上读了两页书，地铁很挤但心里挺静。', 2, 8, 40],
    ['开完周会，方案被否了一半。有点闷，但也不是没道理。', 1, 10, 25],
    ['楼下新开的面馆，汤头很正。', 4, 12, 45],
    ['下午把拖了三天的表格做完了，长出一口气。', 1, 16, 10],
    ['下班走了两站路回家，风很凉。', 3, 19, 5],
    ['和朋友打了半小时电话，聊到以前的事笑了很久。', 0, 21, 30],
    ['睡前翻手机翻到一点，明天一定要早睡。', 5, 0, 55]
  ];

  const added = [];
  for (let d = 5; d >= 0; d--){
    const cnt = d === 0 ? samples.length : Math.min(samples.length, 5 + (d % 3));
    for (let i = 0; i < cnt; i++){
      const s = samples[i % samples.length];
      const day = new Date();
      day.setDate(day.getDate() - d);
      const ts = new Date(day.getFullYear(), day.getMonth(), day.getDate(), s[2], s[3], 0, 0).getTime();
      if (ts > Date.now()) continue;
      const cat = DB.cats[s[1] % DB.cats.length];
      added.push({ id: uid('d'), ts: ts, catId: cat.id, text: s[0] });
    }
  }

  DB.entries = DB.entries.concat(added);
  saveDB();
  renderHome();
  if (currentPage === 'timeline') renderTimeline();
  if (currentPage === 'calendar') renderCalendar();
  renderStats();
  toast('已载入 ' + added.length + ' 条示例');
}

/* ===================================================
   抽屉显隐
   =================================================== */

function show(maskSel, panelSel){
  $(maskSel).classList.add('show');
  $(panelSel).classList.add('show');
}
function hide(maskSel, panelSel){
  $(maskSel).classList.remove('show');
  $(panelSel).classList.remove('show');
}

/* ===================================================
   页面切换
   =================================================== */

function switchPage(name){
  currentPage = name;
  document.querySelectorAll('.page').forEach(p => p.classList.toggle('active', p.id === 'page-' + name));
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.page === name));
  $('#main').scrollTop = 0;

  if (name === 'home') renderHome();
  if (name === 'timeline') renderTimeline();
  if (name === 'calendar') renderCalendar();
  if (name === 'stats') renderStats();
}

/* ===================================================
   绑定
   =================================================== */

function bind(){
  document.querySelectorAll('.tab').forEach(t => {
    t.addEventListener('click', () => switchPage(t.dataset.page));
  });

  $('#punchBtn').addEventListener('click', openSheet);
  $('#goTimeline').addEventListener('click', () => switchPage('timeline'));
  $('#sheetClose').addEventListener('click', () => hide('#sheetMask', '#sheet'));
  $('#sheetMask').addEventListener('click', () => hide('#sheetMask', '#sheet'));
  $('#saveBtn').addEventListener('click', saveEntry);

  // 图片：选图、读取、移除
  $('#imgAdd').addEventListener('click', () => $('#imgInput').click());
  $('#imgInput').addEventListener('change', ev => {
    const files = ev.target.files;
    if (files && files.length) addImages(files);
    ev.target.value = '';   // 允许连续选同一张
  });

  // 编辑态下直接删掉这条记录
  $('#sheetDel').addEventListener('click', () => {
    const id = draft.editingId;
    if (!id) return;
    hide('#sheetMask', '#sheet');
    deleteEntry(id);
  });

  // 大图查看
  $('#lightbox').addEventListener('click', closeLightbox);
  $('#lightboxClose').addEventListener('click', closeLightbox);
  document.addEventListener('keydown', ev => {
    if (ev.key === 'Escape') closeLightbox();
  });

  $('#sheetTime').addEventListener('change', () => {
    const v = $('#sheetTime').value;
    if (!v) return;
    const h = Number(v.split(':')[0]);
    $('#sheetDateLabel').textContent = h < DAY_START ? '凌晨 · 记为前一天' : '今天';
  });

  $('#gearBtn').addEventListener('click', openSettings);
  $('#setClose').addEventListener('click', () => hide('#setMask', '#setPanel'));
  $('#setMask').addEventListener('click', () => hide('#setMask', '#setPanel'));
  $('#addCat').addEventListener('click', () => openCatEditor(null));
  $('#expBtn').addEventListener('click', exportExcel);
  $('#expZipBtn').addEventListener('click', exportBundle);

  // 导入：选文件 → 预览 → 确认
  $('#impBtn').addEventListener('click', () => $('#impInput').click());
  $('#impInput').addEventListener('change', ev => {
    const files = ev.target.files;
    if (files && files[0]) handleImportFile(files[0]);
    ev.target.value = '';   // 允许连续选同一个文件重试
  });
  $('#impClose').addEventListener('click', () => { pendingImport = null; hide('#impMask', '#impPanel'); });
  $('#impCancel').addEventListener('click', () => { pendingImport = null; hide('#impMask', '#impPanel'); });
  $('#impMask').addEventListener('click', () => { pendingImport = null; hide('#impMask', '#impPanel'); });
  $('#impOk').addEventListener('click', applyImport);

  $('#rawDump').addEventListener('click', () => {
    let raw = '';
    try {
      raw = localStorage.getItem(DB_KEY + RESCUE_SUFFIX) || '';
      if (!raw) raw = localStorage.getItem(DB_KEY) || '';
    } catch(e){}
    if (!raw){ toast('读不到原始数据'); return; }
    const blob = new Blob([raw], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'flow-rescue-' + ymd(new Date()) + '.txt';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast('已下载，发给我即可找回');
  });

  $('#retrySave').addEventListener('click', () => {
    const ok = saveDB();
    renderStorageCheck();
    toast(ok ? '写入成功' : '还是不行，换个浏览器试试');
  });

  $('#clearBtn').addEventListener('click', () => {
    if (!DB.entries.length){ toast('还没有记录'); return; }
    if (confirm('清空后无法恢复，确定删除全部 ' + DB.entries.length + ' 条记录和照片？')){
      DB.entries = [];
      saveDB();
      // 照片一起清掉，否则会留在 IndexedDB 里占空间
      imgClear();
      imgURLs.forEach(p => p.then(u => { if (u) URL.revokeObjectURL(u); }).catch(() => {}));
      imgURLs.clear();
      renderSettings(); refreshAll();
      toast('已清空');
    }
  });

  $('#catClose').addEventListener('click', () => hide('#catMask', '#catPanel'));
  $('#catMask').addEventListener('click', () => hide('#catMask', '#catPanel'));
  $('#catSave').addEventListener('click', saveCat);
  $('#catDelete').addEventListener('click', deleteCat);

  $('#tlPrev').addEventListener('click', () => { tlDate = shiftDay(tlDate, -1); renderTimeline(); });
  $('#tlNext').addEventListener('click', () => {
    if (tlDate >= todayKey()) return;
    tlDate = shiftDay(tlDate, 1);
    renderTimeline();
  });

  $('#calPrev').addEventListener('click', () => {
    calCursor = new Date(calCursor.getFullYear(), calCursor.getMonth() - 1, 1);
    renderCalendar();
  });
  $('#calNext').addEventListener('click', () => {
    calCursor = new Date(calCursor.getFullYear(), calCursor.getMonth() + 1, 1);
    renderCalendar();
  });

  $('#entryText').addEventListener('keydown', ev => {
    if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') saveEntry();
  });
}

/* ===================================================
   锁定视口：不让页面被双指放大、双击放大
   =================================================== */

function lockZoom(){
  const block = e => e.preventDefault();
  ['gesturestart', 'gesturechange', 'gestureend'].forEach(k => {
    document.addEventListener(k, block, { passive: false });
  });

  // 两指以上一律不缩放；单指保留正常滚动
  document.addEventListener('touchmove', e => {
    if (e.touches && e.touches.length > 1) e.preventDefault();
  }, { passive: false });

  // 输入框聚焦时 iOS 可能整页位移，失焦后拉回来
  document.addEventListener('focusout', () => {
    requestAnimationFrame(() => {
      if (window.scrollX || window.scrollY) window.scrollTo(0, 0);
      const main = $('#main');
      if (main && main.scrollLeft) main.scrollLeft = 0;
    });
  });
}

/* ---------------- 启动 ---------------- */

function init(){
  loadDB();
  applyTheme();
  lockZoom();

  tlDate = todayKey();
  calSelected = todayKey();
  calCursor = new Date();
  calCursor.setDate(1);

  bind();
  renderHome();
}

init();
