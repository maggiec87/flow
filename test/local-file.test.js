/** 验证 dist/index.html 用 file:// 双击打开的可用性（无网络、无服务器） */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const FILE = 'file:///' + path.resolve(__dirname, '..', 'dist', 'index.html').replace(/\\/g, '/');
const IMG = path.join(__dirname, 'fixtures', 'p1.jpg');

let pass = 0, fail = 0;
const ok = (n, c, e) => { if (c) { pass++; console.log('  ✓ ' + n); } else { fail++; console.log('  ✗ ' + n + ' → ' + JSON.stringify(e)); } };

(async () => {
  // 造一张测试图
  if (!fs.existsSync(IMG)) {
    const { execSync } = require('child_process');
    execSync('python -c "from PIL import Image; Image.new(\'RGB\',(800,600),(90,160,140)).save(r\'' + IMG + '\')"');
  }

  const exe = ['C:/Program Files/Google/Chrome/Application/chrome.exe',
               'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'].find(p => fs.existsSync(p));
  const browser = await chromium.launch(exe ? { executablePath: exe } : { channel: 'chrome' });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();

  const errs = [];
  page.on('pageerror', e => errs.push('pageerror: ' + e));
  page.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  page.on('requestfailed', r => errs.push('请求失败: ' + r.url()));

  console.log('\n[1] 打开 ' + FILE);
  await page.goto(FILE, { waitUntil: 'load' });
  await page.waitForTimeout(600);
  ok('页面渲染出四页导航', (await page.locator('.tab').count()) === 4);
  ok('内联样式生效', (await page.evaluate(() => getComputedStyle(document.body).backgroundColor)) === 'rgb(241, 250, 246)');
  ok('没有任何外部请求失败', errs.length === 0, errs.slice(0, 3));

  console.log('\n[2] 写一条带图片的记录');
  await page.click('#punchBtn');
  await page.waitForSelector('#sheet.show');
  await page.fill('#entryText', '本地文件测试：这条要能存住');
  await page.setInputFiles('#imgInput', IMG);
  await page.waitForTimeout(1200);
  const draftImgs = await page.evaluate(() => draft.images.length);
  ok('图片进了草稿', draftImgs === 1, draftImgs);
  await page.click('#saveBtn');
  await page.waitForTimeout(900);

  const saved = await page.evaluate(() => ({
    n: DB.entries.length,
    imgs: DB.entries[0] ? DB.entries[0].images.length : -1,
    ls: (JSON.parse(localStorage.getItem('tl_diary_v2') || '{}').entries || []).length
  }));
  ok('记录已保存', saved.n === 1, saved);
  ok('localStorage 存档成功', saved.ls === 1, saved);
  ok('图片 id 已挂到记录', saved.imgs === 1, saved);

  console.log('\n[3] 刷新后还在吗');
  await page.reload({ waitUntil: 'load' });
  await page.waitForTimeout(700);
  const after = await page.evaluate(async () => {
    const e = DB.entries[0];
    const blob = e && e.images[0] ? await imgGet(e.images[0].id) : null;
    return { n: DB.entries.length, text: e && e.text, blobSize: blob ? blob.size : 0 };
  });
  ok('刷新后记录仍在', after.n === 1 && after.text === '本地文件测试：这条要能存住', after);
  ok('刷新后照片仍可读出', after.blobSize > 1000, after.blobSize);

  console.log('\n[4] 导出 Excel 是否能生成');
  const exp = await page.evaluate(() => {
    const rows = [['日期', '星期', '时间', '分类', '图片', '内容']];
    DB.entries.forEach(e => rows.push(['2026-12-11', '星期五', '15:30', catName(e.catId), '', e.text]));
    const bytes = buildXlsx(rows);
    return bytes.length;
  });
  ok('xlsx 字节生成正常', exp > 1000, exp);

  console.log('\n[5] 本地文件里导入 Excel');
  await page.click('#gearBtn');
  await page.waitForTimeout(600);
  await page.setInputFiles('#impInput', path.join(__dirname, 'fixtures', 'legacy.xlsx'));
  await page.waitForSelector('#impPanel.show', { timeout: 10000 });
  const sum = await page.innerText('#impSummary');
  await page.click('#impOk');
  await page.waitForSelector('#impPanel:not(.show)', { timeout: 10000 });
  const impN = await page.evaluate(() => DB.entries.length);
  ok('导入预览正常', /新增\s*\n?4 条/.test(sum), sum.replace(/\n+/g, ' '));
  ok('导入后共 5 条', impN === 5, impN);

  await page.screenshot({ path: path.join(__dirname, 'shot-file.png') });
  await browser.close();
  console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
