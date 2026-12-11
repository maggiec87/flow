/**
 * 导入功能端到端测试：真跑页面，真点按钮，真读 IndexedDB
 * 用法： node test/import.test.js
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const FIX = path.join(__dirname, 'fixtures');
const URL = 'http://127.0.0.1:8911/index.html';

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? ' → ' + JSON.stringify(extra) : '')); }
}

const LEGACY_ROWS = [
  ['日期', '星期', '时间', '分类', '图片', '内容'],
  ['2026-12-01', '星期一', '08:10', '学习', '2 张', '早上读了两章书\n第二行也要留住'],
  ['2026-12-01', '星期一', '21:30', '日常', '', '晚上散步，风很凉'],
  ['2026-12-02', '星期二', '13:00', '工作', '', '改稿子，顺手清了收件箱'],
  ['2026-12-02', '星期二', '00:20', '休息', '', '凌晨这条归前一天'],
];

(async () => {
  const exe = ['C:/Program Files/Google/Chrome/Application/chrome.exe',
               'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe']
              .find(p => fs.existsSync(p));
  const browser = await chromium.launch(exe ? { executablePath: exe } : { channel: 'chrome' });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });

  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

  async function fresh() {
    await page.goto(URL, { waitUntil: 'load' });
    await page.evaluate(async () => {
      localStorage.clear();
      await new Promise(res => {
        const r = indexedDB.deleteDatabase('flow-diary');
        r.onsuccess = r.onerror = r.onblocked = res;
      });
    });
    await page.reload({ waitUntil: 'load' });
  }

  async function openSettingsAndImport(file) {
    const opened = await page.evaluate(() => document.querySelector('#setPanel').classList.contains('show'));
    if (!opened) {
      await page.click('#gearBtn');
      await page.waitForSelector('#setPanel.show');
    }
    await page.setInputFiles('#impInput', file);
    await page.waitForSelector('#impPanel.show', { timeout: 8000 });
    return page.innerText('#impSummary');
  }

  /* ---------- 1. 用页面自己的 buildXlsx 造一份「老版导出」的 xlsx ---------- */
  console.log('\n[1] 生成老格式 Excel');
  await fresh();
  const b64 = await page.evaluate(rows => {
    const bytes = buildXlsx(rows);
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s);
  }, LEGACY_ROWS);
  const xlsxPath = path.join(FIX, 'legacy.xlsx');
  fs.writeFileSync(xlsxPath, Buffer.from(b64, 'base64'));
  ok('xlsx 已生成', fs.statSync(xlsxPath).size > 1000, fs.statSync(xlsxPath).size);

  /* ---------- 2. 导入 xlsx ---------- */
  console.log('\n[2] 导入 Excel');
  await fresh();
  const summary = await openSettingsAndImport(xlsxPath);
  console.log('  预览：' + summary.replace(/\n+/g, ' | '));
  ok('预览显示新增 4 条', /新增\s*\n?4 条/.test(summary), summary);
  ok('提示说明 Excel 不含照片', /纯文字/.test(await page.innerText('#impHint')));

  await page.click('#impOk');
  await page.waitForSelector('#impPanel:not(.show)', { timeout: 8000 });

  const st = await page.evaluate(() => ({
    n: DB.entries.length,
    texts: DB.entries.map(e => e.text),
    times: DB.entries.map(e => new Date(e.ts).getFullYear() + '-' +
      String(new Date(e.ts).getMonth() + 1).padStart(2, '0') + '-' +
      String(new Date(e.ts).getDate()).padStart(2, '0') + ' ' +
      String(new Date(e.ts).getHours()).padStart(2, '0') + ':' +
      String(new Date(e.ts).getMinutes()).padStart(2, '0')),
    cats: DB.cats.map(c => c.name),
    imgs: DB.entries.reduce((a, e) => a + e.images.length, 0),
    saved: JSON.parse(localStorage.getItem('tl_diary_v2') || '{}').entries.length
  }));
  ok('导入 4 条', st.n === 4, st.n);
  ok('时间还原正确', st.times.join(';') === '2026-12-01 08:10;2026-12-01 21:30;2026-12-02 00:20;2026-12-02 13:00', st.times);
  ok('换行保留', st.texts.some(t => t.indexOf('\n') > 0), st.texts);
  ok('分类复用（未乱建）', st.cats.length === 6 && st.cats.includes('学习') && st.cats.includes('工作'), st.cats);
  ok('Excel 无照片', st.imgs === 0, st.imgs);
  ok('已写入 localStorage', st.saved === 4, st.saved);

  await page.reload({ waitUntil: 'load' });
  ok('刷新后仍在', (await page.evaluate(() => DB.entries.length)) === 4);

  /* ---------- 3. 重复导入不产生副本 ---------- */
  console.log('\n[3] 重复导入去重');
  const s2 = await openSettingsAndImport(xlsxPath);
  console.log('  预览：' + s2.replace(/\n+/g, ' | '));
  ok('识别为 0 新增', /新增\s*\n?0 条/.test(s2), s2);
  ok('按钮禁用', await page.isDisabled('#impOk'));
  await page.click('#impCancel');
  ok('条数没变', (await page.evaluate(() => DB.entries.length)) === 4);

  /* ---------- 4. 导入打包 zip（照片） ---------- */
  console.log('\n[4] 导入打包 zip（deflate + sharedStrings + 照片）');
  const s3 = await openSettingsAndImport(path.join(FIX, 'bundle.zip'));
  console.log('  预览：' + s3.replace(/\n+/g, ' | '));
  ok('预览显示新增 2 条', /新增\s*\n?2 条/.test(s3), s3);
  ok('预览显示 2 张照片', /照片\s*\n?2 张/.test(s3), s3);

  await page.click('#impOk');
  await page.waitForSelector('#impPanel:not(.show)', { timeout: 10000 });

  const zres = await page.evaluate(async () => {
    const e = DB.entries.find(x => x.text.indexOf('带两张照片') >= 0);
    if (!e) return { found: false };
    const blobs = [];
    for (const im of e.images) {
      const b = await imgGet(im.id);
      blobs.push(b ? { type: b.type, size: b.size, w: im.w, h: im.h } : null);
    }
    return {
      found: true, total: DB.entries.length,
      images: e.images.length, blobs: blobs,
      saved: JSON.parse(localStorage.getItem('tl_diary_v2')).entries
        .filter(x => x.images.length).length,
      cat: catName(e.catId), ts: new Date(e.ts).toString().slice(0, 21)
    };
  });
  ok('zip 里两条都进来了', zres.total === 6, zres.total);
  ok('照片 2 张挂到记录上', zres.images === 2, zres.images);
  ok('照片数据可读出', zres.blobs.every(b => b && b.size > 500 && b.type === 'image/jpeg'), zres.blobs);
  ok('照片宽高已记录', zres.blobs.every(b => b.w > 0 && b.h > 0), zres.blobs);
  ok('分类正确', zres.cat === '日常', zres.cat);

  /* ---------- 5. GBK 编码 CSV ---------- */
  console.log('\n[5] 导入 GBK 编码 CSV');
  const s4 = await openSettingsAndImport(path.join(FIX, 'gbk.csv'));
  ok('CSV 新增 2 条', /新增\s*\n?2 条/.test(s4), s4);
  await page.click('#impOk');
  await page.waitForSelector('#impPanel:not(.show)', { timeout: 8000 });
  const csv = await page.evaluate(() => ({
    n: DB.entries.length,
    hit: DB.entries.some(e => e.text.indexOf('GBK 编码的表格也要能读') >= 0),
    cat: DB.entries.filter(e => e.text.indexOf('GBK') >= 0).map(e => catName(e.catId))[0]
  }));
  ok('CSV 中文未乱码', csv.hit === true, csv);
  ok('CSV 分类正确', csv.cat === '运动', csv.cat);
  ok('总数 8 条', csv.n === 8, csv.n);

  /* ---------- 6. 被 Excel 重新保存过的 xlsx（日期变序列号） ---------- */
  console.log('\n[6] 真日期序列号的 xlsx');
  const s5 = await openSettingsAndImport(path.join(FIX, 'native-dates.xlsx'));
  ok('新增 2 条', /新增\s*\n?2 条/.test(s5), s5);
  await page.click('#impOk');
  await page.waitForSelector('#impPanel:not(.show)', { timeout: 8000 });
  const nat = await page.evaluate(() => {
    const e = DB.entries.find(x => x.text.indexOf('重新保存过') >= 0);
    const f = DB.entries.find(x => x.text.indexOf('深夜那条') >= 0);
    const fmt = x => x ? new Date(x.ts).toISOString().slice(0, 16).replace('T', ' ') : '';
    return { ts: fmt(e), ts2: fmt(f), n: DB.entries.length };
  });
  ok('序列号日期还原正确', nat.ts === '2026-12-06 01:05', nat.ts);
  ok('23:40 那条也正确', nat.ts2 === '2026-12-06 15:40', nat.ts2);

  /* ---------- 7. 导入后各页面能渲染 ---------- */
  console.log('\n[7] 导入后界面');
  await page.click('#setClose');
  for (const t of ['timeline', 'calendar', 'stats', 'home']) {
    await page.click('.tab[data-page="' + t + '"]');
    await page.waitForTimeout(220);
  }
  ok('首页正常', await page.isVisible('#punchBtn'));

  await page.click('.tab[data-page="calendar"]');
  await page.waitForTimeout(250);
  await page.click('.cal-cell[data-date="2026-12-01"]');
  await page.waitForTimeout(250);
  const cal = await page.evaluate(() => ({
    days: document.querySelectorAll('.cal-cell.has-rec').length,
    detail: (document.querySelector('.cd-list') || {}).innerText || ''
  }));
  ok('日历标出有记录的日子', cal.days >= 3, cal.days);
  ok('日历详情里能看到导入的内容', cal.detail.indexOf('早上读了两章书') >= 0, cal.detail.slice(0, 80));
  await page.screenshot({ path: path.join(__dirname, 'shot-calendar.png') });

  await page.click('.tab[data-page="home"]');
  await page.waitForTimeout(200);
  await page.click('#gearBtn');
  await page.waitForSelector('#setPanel.show');
  await page.screenshot({ path: path.join(__dirname, 'shot-settings.png') });

  await page.setInputFiles('#impInput', path.join(FIX, 'bundle.zip'));
  await page.waitForSelector('#impPanel.show', { timeout: 8000 });
  await page.screenshot({ path: path.join(__dirname, 'shot-import.png') });

  ok('无 JS 报错', errors.length === 0, errors.slice(0, 3));

  await browser.close();
  console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('测试异常：', e); process.exit(2); });
