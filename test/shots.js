/** 只截图：设置页数据区、导入确认面板 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const FIX = path.join(__dirname, 'fixtures');
const URL = 'http://127.0.0.1:8911/index.html';

(async () => {
  const exe = ['C:/Program Files/Google/Chrome/Application/chrome.exe',
               'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'].find(p => fs.existsSync(p));
  const browser = await chromium.launch(exe ? { executablePath: exe } : { channel: 'chrome' });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  await page.goto(URL, { waitUntil: 'load' });
  await page.evaluate(async () => {
    localStorage.clear();
    await new Promise(r => { const q = indexedDB.deleteDatabase('flow-diary'); q.onsuccess = q.onerror = q.onblocked = r; });
  });
  await page.reload({ waitUntil: 'load' });

  await page.click('#gearBtn');
  await page.waitForTimeout(700);
  await page.evaluate(() => { const el = document.querySelector('.set-scroll'); if (el) el.scrollTop = el.scrollHeight; });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(__dirname, 'ui-data-block.png') });

  await page.setInputFiles('#impInput', path.join(FIX, 'bundle.zip'));
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(__dirname, 'ui-import.png') });

  await browser.close();
  console.log('截图完成');
})().catch(e => { console.error(e); process.exit(1); });
