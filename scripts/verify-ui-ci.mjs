#!/usr/bin/env node
/**
 * Zero-dependency-server + Playwright Cloud UI Verifier for Project Dashboard
 * Runs in GitHub Actions on ai/** preview branches before merging to main.
 * Checks JS syntax, Desktop (1440x900), Mobile (390x844), console errors, overflow,
 * and saves desktop-verify.png, mobile-verify.png, and report.json into ./verify-out/.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const rootDir = process.cwd();
const outDir = path.join(rootDir, 'verify-out');
fs.mkdirSync(outDir, { recursive: true });

// 1. JS syntax check on all app modules
const jsFiles = ['app.js', 'sw.js'];
const modulesDir = path.join(rootDir, 'modules');
if (fs.existsSync(modulesDir)) {
  for (const f of fs.readdirSync(modulesDir)) {
    if (f.endsWith('.js')) jsFiles.push(path.join('modules', f));
  }
}
for (const file of jsFiles) {
  execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
}

// 2. Lightweight static server
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.md': 'text/markdown; charset=utf-8',
};

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  let filePath = path.join(rootDir, urlPath === '/' ? 'index.html' : urlPath);
  if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
    filePath = path.join(filePath, 'index.html');
  }
  if (!fs.existsSync(filePath)) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
});

await new Promise((resolve) => server.listen(4173, '127.0.0.1', resolve));

const report = {
  passed: true,
  timestamp: new Date().toISOString(),
  consoleErrors: [],
  pageErrors: [],
  checks: {},
};

async function loadPlaywright() {
  if (process.env.PW_DIR) {
    const req = createRequire(path.join(process.env.PW_DIR, 'package.json'));
    return req('playwright');
  }
  return await import('playwright');
}

try {
  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch({ headless: true });

  const attachListeners = (page, label) => {
    page.on('console', (m) => {
      if (m.type() !== 'error') return;
      const txt = m.text();
      // Shared GitHub Actions runner IPs occasionally receive unauthenticated 403 rate-limit responses from api.github.com
      if (/status of 403\b/i.test(txt)) return;
      report.consoleErrors.push(`[${label}] ${txt}`);
    });
    page.on('pageerror', (e) => report.pageErrors.push(`[${label}] ${e.message}`));
    page.on('response', (res) => {
      if (res.status() >= 400 && res.url().startsWith('http://127.0.0.1:')) {
        report.consoleErrors.push(`[${label}] Local HTTP ${res.status()}: ${res.url()}`);
      }
    });
  };

  // --- DESKTOP 1440x900 ---
  const dCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const dPage = await dCtx.newPage();
  attachListeners(dPage, 'desktop');

  await dPage.goto('http://127.0.0.1:4173/', { waitUntil: 'networkidle' });
  await dPage.waitForTimeout(900);
  const checkOverflow = (page) =>
    page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);

  const dViews = {};
  dViews.home = !(await checkOverflow(dPage));
  await dPage.screenshot({ path: path.join(outDir, 'desktop-verify.png') });

  for (const v of ['projects', 'tasks', 'chats']) {
    await dPage.click(`[data-view="${v}"]`);
    await dPage.waitForTimeout(350);
    dViews[v] = !(await checkOverflow(dPage));
  }
  await dPage.click('#sidebarSettingsBtn');
  await dPage.waitForTimeout(300);
  dViews.settings = !(await checkOverflow(dPage));
  report.checks.desktopOverflow = Object.values(dViews).every(Boolean);
  report.checks.desktopViews = dViews;
  await dCtx.close();

  // --- MOBILE 390x844 ---
  const mCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mPage = await mCtx.newPage();
  attachListeners(mPage, 'mobile');

  await mPage.goto('http://127.0.0.1:4173/', { waitUntil: 'networkidle' });
  await mPage.waitForTimeout(900);
  const mobileGeom = await mPage.evaluate(() => {
    const nav = document.querySelector('.mobile-bottom-nav')?.getBoundingClientRect();
    const fab = document.querySelector('#mobileFabNewTaskBtn')?.getBoundingClientRect();
    return {
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      navFlushBottom: nav ? Math.abs(nav.bottom - window.innerHeight) <= 2 : false,
      fabClearOfNav: nav && fab ? fab.bottom < nav.top : false,
    };
  });
  const mViews = { home: !mobileGeom.overflow };
  await mPage.screenshot({ path: path.join(outDir, 'mobile-verify.png') });

  for (const v of ['projects', 'tasks', 'chats']) {
    await mPage.click(`.mobile-bottom-nav [data-view="${v}"]`);
    await mPage.waitForTimeout(350);
    mViews[v] = !(await checkOverflow(mPage));
  }

  // Verify scrolled mobile Tasks View dropdown bottom sheet stays inside viewport and is clickable
  await mPage.click('.mobile-bottom-nav [data-view="tasks"]');
  await mPage.waitForTimeout(300);
  const scrolledOk = await mPage.evaluate(() => {
    const vc = document.getElementById('mainView');
    if (!vc) return false;
    vc.scrollTop = 180;
    return true;
  });
  await mPage.waitForTimeout(150);
  await mPage.click('#viewDropdownBtn');
  await mPage.waitForTimeout(260);
  const ddCheck = await mPage.evaluate(() => {
    const menu = document.getElementById('viewDropdownMenu');
    if (!menu || menu.classList.contains('hidden')) return { visible: false, inViewport: false };
    const r = menu.getBoundingClientRect();
    return {
      visible: true,
      inViewport: r.top >= 0 && r.bottom <= window.innerHeight + 2 && r.height > 40,
      parentIsBody: menu.parentElement === document.body,
    };
  });
  report.checks.mobileTaskDropdownInViewport = scrolledOk && ddCheck.visible && ddCheck.inViewport && ddCheck.parentIsBody;
  if (ddCheck.visible) {
    await mPage.click('#viewDropdownMenu [data-pick-layout="cards"]');
    await mPage.waitForTimeout(250);
  }
  if (!report.checks.mobileTaskDropdownInViewport) report.passed = false;
  await mPage.click('#mobileMenuBtn');
  await mPage.waitForTimeout(250);
  await mPage.click('#sidebarSettingsBtn');
  await mPage.waitForTimeout(300);
  mViews.settings = !(await checkOverflow(mPage));
  await mPage.click('[data-close-modal]');
  await mPage.waitForTimeout(200);

  // Verify Quick Capture modal on mobile (no overflow, hidden Alt+N badge, non-occluded footer)
  await mPage.click('.mobile-bottom-nav [data-view="home"]');
  await mPage.waitForTimeout(250);
  await mPage.click('#mobileFabNewTaskBtn');
  await mPage.waitForTimeout(300);
  const qcCheck = await mPage.evaluate(() => {
    const kbd = document.querySelector('.qc-kbd');
    const kbdVisible = kbd ? getComputedStyle(kbd).display !== 'none' : false;
    const footer = document.querySelector('.qc-footer')?.getBoundingClientRect();
    const scrollBody = document.querySelector('.qc-scroll-body')?.getBoundingClientRect();
    return {
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      kbdHidden: !kbdVisible,
      scrollClearOfFooter: scrollBody && footer ? scrollBody.bottom <= footer.top + 2 : true,
    };
  });
  mViews.quickCapture = !qcCheck.overflow;
  report.checks.mobileQcKbdHidden = qcCheck.kbdHidden;
  report.checks.mobileQcFooterClear = qcCheck.scrollClearOfFooter;

  report.checks.mobileOverflow = Object.values(mViews).every(Boolean);
  report.checks.mobileViews = mViews;
  report.checks.mobileNavFlush = mobileGeom.navFlushBottom;
  report.checks.mobileFabClear = mobileGeom.fabClearOfNav;
  await mCtx.close();

  await browser.close();

  if (
    report.pageErrors.length > 0 ||
    report.consoleErrors.length > 0 ||
    !report.checks.desktopOverflow ||
    !report.checks.mobileOverflow ||
    !report.checks.mobileTaskDropdownInViewport ||
    !report.checks.mobileQcKbdHidden ||
    !report.checks.mobileQcFooterClear ||
    !report.checks.mobileNavFlush ||
    !report.checks.mobileFabClear
  ) {
    report.passed = false;
  }
} catch (err) {
  report.passed = false;
  report.pageErrors.push(err.message || String(err));
} finally {
  server.close();
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log('Cloud UI Verify Report:', JSON.stringify(report, null, 2));
  if (!report.passed) process.exit(1);
}
