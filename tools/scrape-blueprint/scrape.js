#!/usr/bin/env node
/**
 * Landing-page blueprint scraper.
 *
 * Usage:
 *   node scrape.js <url> [outDir]
 *
 * Produces in outDir (default: ./output/<hostname>-<path>):
 *   raw.html            fully rendered DOM after scroll (lazy content loaded)
 *   blueprint.md        human-readable blueprint: section-by-section outline,
 *                       copy, CTAs, links, forms, media, fonts, color palette
 *   blueprint.json      machine-readable version of the same
 *   requests.json       every network request (scripts, fonts, images, pixels)
 *   assets/             downloaded images, fonts, stylesheets
 *   desktop.png         full-page screenshot 1440px wide
 *   mobile.png          full-page screenshot 390px wide (2x)
 */
const { chromium, devices } = require('playwright');
const fs = require('fs');
const path = require('path');

const url = process.argv[2];
if (!url) { console.error('Usage: node scrape.js <url> [outDir]'); process.exit(1); }
const u = new URL(url);
const slug = (u.hostname + u.pathname).replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '');
const outDir = process.argv[3] || path.join(__dirname, 'output', slug);
fs.mkdirSync(path.join(outDir, 'assets'), { recursive: true });

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36';

async function autoScroll(page) {
  await page.evaluate(async () => {
    const step = 500;
    for (let y = 0; y < document.body.scrollHeight; y += step) {
      window.scrollTo(0, y);
      await new Promise(r => setTimeout(r, 120));
    }
    window.scrollTo(0, 0);
  });
}

(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: ['--no-sandbox'],
  });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, userAgent: UA });
  const page = await ctx.newPage();

  const requests = [];
  const bodies = new Map();
  page.on('response', async (r) => {
    const req = r.request();
    const entry = { url: r.url(), status: r.status(), type: req.resourceType(), contentType: r.headers()['content-type'] || '' };
    requests.push(entry);
    if (['image', 'font', 'stylesheet'].includes(entry.type) && r.status() === 200) {
      try { bodies.set(r.url(), await r.body()); } catch (_) {}
    }
  });

  const resp = await page.goto(url, { waitUntil: 'networkidle', timeout: 120000 });
  console.log('HTTP', resp && resp.status(), resp && resp.url());
  await page.waitForTimeout(3000);
  await autoScroll(page);
  await page.waitForTimeout(2000);

  fs.writeFileSync(path.join(outDir, 'raw.html'), await page.content());
  await page.screenshot({ path: path.join(outDir, 'desktop.png'), fullPage: true });

  // ---- Structural extraction in-page ----
  const data = await page.evaluate(() => {
    const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
    const sel = (root, q) => Array.from(root.querySelectorAll(q));
    const cs = (el) => getComputedStyle(el);
    const visible = (el) => { const r = el.getBoundingClientRect(); const s = cs(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };

    const meta = {};
    sel(document, 'meta').forEach(m => { const k = m.getAttribute('name') || m.getAttribute('property'); if (k) meta[k] = m.getAttribute('content'); });

    // Candidate sections: direct children of main/body that look like blocks.
    const main = document.querySelector('main');
    let blocks = sel(main || document.body, ':scope > *').filter(visible);
    // If a wrapper hides everything in one child, descend once.
    if (blocks.length <= 2) {
      const deeper = blocks.flatMap(b => sel(b, ':scope > *').filter(visible));
      if (deeper.length > blocks.length) blocks = deeper;
    }
    // header/nav/footer usually sit outside <main>; keep them in the outline.
    if (main) {
      const outside = (q) => sel(document, q).filter(el => visible(el) && !main.contains(el) && !blocks.includes(el));
      blocks = [...outside('header, nav'), ...blocks, ...outside('footer')];
    }
    blocks = blocks.filter(el => !['script', 'style', 'noscript', 'link'].includes(el.tagName.toLowerCase()));
    const sections = blocks.map((el, i) => {
      const r = el.getBoundingClientRect();
      const s = cs(el);
      return {
        index: i + 1,
        tag: el.tagName.toLowerCase(),
        id: el.id || null,
        classes: el.className && typeof el.className === 'string' ? el.className.split(/\s+/).filter(Boolean).slice(0, 8) : [],
        top: Math.round(r.top + window.scrollY),
        height: Math.round(r.height),
        background: s.backgroundColor,
        backgroundImage: s.backgroundImage !== 'none' ? s.backgroundImage.slice(0, 200) : null,
        color: s.color,
        headings: sel(el, 'h1,h2,h3,h4').filter(visible).map(h => ({ level: h.tagName.toLowerCase(), text: clean(h.innerText), font: cs(h).fontFamily, size: cs(h).fontSize, weight: cs(h).fontWeight, color: cs(h).color })),
        paragraphs: sel(el, 'p,li,blockquote').filter(visible).map(p => clean(p.innerText)).filter(t => t.length > 0).slice(0, 80),
        ctas: sel(el, 'a,button,[role=button],input[type=submit]').filter(visible).map(b => ({ text: clean(b.innerText || b.value), href: b.getAttribute('href'), bg: cs(b).backgroundColor, color: cs(b).color, radius: cs(b).borderRadius, font: cs(b).fontFamily, size: cs(b).fontSize, weight: cs(b).fontWeight })).filter(b => b.text),
        images: sel(el, 'img').map(im => ({ src: im.currentSrc || im.src, alt: im.alt, w: im.naturalWidth, h: im.naturalHeight })),
        media: sel(el, 'video,iframe,source').map(m => ({ tag: m.tagName.toLowerCase(), src: m.src || m.getAttribute('data-src') || m.getAttribute('srcdoc') && 'srcdoc', poster: m.poster || null })),
        forms: sel(el, 'form').map(f => ({ action: f.action, method: f.method, fields: sel(f, 'input,select,textarea').map(x => ({ type: x.type, name: x.name, placeholder: x.placeholder, required: x.required })) })),
        textSample: clean(el.innerText).slice(0, 600),
      };
    });

    // Fonts and color palette across the page.
    const fontCounts = {};
    const colorCounts = {};
    sel(document, 'body *').filter(visible).slice(0, 5000).forEach(el => {
      const s = cs(el);
      fontCounts[s.fontFamily] = (fontCounts[s.fontFamily] || 0) + 1;
      [s.color, s.backgroundColor, s.borderColor].forEach(c => { if (c && c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') colorCounts[c] = (colorCounts[c] || 0) + 1; });
    });
    const top = (o, n) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => ({ value: k, uses: v }));

    const cssVars = {};
    const rootStyle = cs(document.documentElement);
    try {
      for (const sheet of document.styleSheets) {
        let rules; try { rules = sheet.cssRules; } catch (_) { continue; }
        for (const rule of rules) {
          if (rule.selectorText === ':root' || rule.selectorText === 'html' || rule.selectorText === 'body') {
            for (const p of rule.style) if (p.startsWith('--')) cssVars[p] = rule.style.getPropertyValue(p).trim();
          }
        }
      }
    } catch (_) {}

    return {
      title: document.title,
      lang: document.documentElement.lang,
      meta,
      canonical: (document.querySelector('link[rel=canonical]') || {}).href || null,
      favicon: (document.querySelector('link[rel*=icon]') || {}).href || null,
      bodyBackground: cs(document.body).backgroundColor,
      bodyFont: cs(document.body).fontFamily,
      pageHeight: document.body.scrollHeight,
      fonts: top(fontCounts, 10),
      colors: top(colorCounts, 20),
      cssVars,
      stylesheets: sel(document, 'link[rel=stylesheet]').map(l => l.href),
      scripts: sel(document, 'script[src]').map(s => s.src),
      fontLinks: sel(document, 'link[href*="fonts."]').map(l => l.href),
      navLinks: sel(document, 'header a, nav a').filter(visible).map(a => ({ text: clean(a.innerText), href: a.href })),
      footerLinks: sel(document, 'footer a').map(a => ({ text: clean(a.innerText), href: a.href })),
      allLinks: sel(document, 'a[href]').map(a => ({ text: clean(a.innerText), href: a.href })).filter(a => a.text).slice(0, 300),
      sections,
    };
  });

  // ---- Save assets ----
  const assetIndex = [];
  for (const [aUrl, body] of bodies) {
    try {
      const p = new URL(aUrl).pathname;
      let name = path.basename(p) || 'index';
      if (!/\.[a-z0-9]{2,5}$/i.test(name)) name += '.bin';
      let target = path.join(outDir, 'assets', name), n = 1;
      while (fs.existsSync(target)) target = path.join(outDir, 'assets', `${n++}-${name}`);
      fs.writeFileSync(target, body);
      assetIndex.push({ url: aUrl, file: path.relative(outDir, target), bytes: body.length });
    } catch (_) {}
  }

  // ---- Mobile screenshot ----
  const mctx = await browser.newContext({ ...devices['iPhone 13'], userAgent: UA });
  const mpage = await mctx.newPage();
  await mpage.goto(url, { waitUntil: 'networkidle', timeout: 120000 }).catch(() => {});
  await mpage.waitForTimeout(3000);
  await autoScroll(mpage);
  await mpage.screenshot({ path: path.join(outDir, 'mobile.png'), fullPage: true });
  await browser.close();

  // ---- Write JSON ----
  const blueprint = { sourceUrl: url, scrapedAt: new Date().toISOString(), ...data, assets: assetIndex };
  fs.writeFileSync(path.join(outDir, 'blueprint.json'), JSON.stringify(blueprint, null, 2));
  fs.writeFileSync(path.join(outDir, 'requests.json'), JSON.stringify(requests, null, 2));

  // ---- Write Markdown ----
  const md = [];
  md.push(`# Blueprint: ${data.title}`, '', `Source: ${url}`, `Scraped: ${blueprint.scrapedAt}`, '');
  md.push('## Meta', '', `- Title: ${data.title}`, `- Lang: ${data.lang}`, `- Description: ${data.meta.description || data.meta['og:description'] || '(none)'}`, `- OG image: ${data.meta['og:image'] || '(none)'}`, `- Canonical: ${data.canonical || '(none)'}`, `- Page height (desktop): ${data.pageHeight}px`, '');
  md.push('## Design tokens', '', `- Body background: ${data.bodyBackground}`, `- Body font: ${data.bodyFont}`, '', '### Fonts (by usage)', ...data.fonts.map(f => `- ${f.value} (${f.uses})`), '', '### Colors (by usage)', ...data.colors.map(c => `- ${c.value} (${c.uses})`), '');
  if (Object.keys(data.cssVars).length) md.push('### CSS variables', ...Object.entries(data.cssVars).map(([k, v]) => `- ${k}: ${v}`), '');
  if (data.fontLinks.length) md.push('### Font links', ...data.fontLinks.map(l => `- ${l}`), '');
  md.push('## Navigation', '', ...(data.navLinks.length ? data.navLinks.map(l => `- [${l.text}](${l.href})`) : ['(none)']), '');
  md.push('## Sections (top to bottom)', '');
  for (const s of data.sections) {
    md.push(`### ${s.index}. <${s.tag}>${s.id ? '#' + s.id : ''}${s.classes.length ? ' .' + s.classes.join('.') : ''}`, '', `- Position: top ${s.top}px, height ${s.height}px`, `- Background: ${s.background}${s.backgroundImage ? ' / ' + s.backgroundImage : ''}`, `- Text color: ${s.color}`, '');
    if (s.headings.length) md.push('**Headings**', ...s.headings.map(h => `- ${h.level}: "${h.text}" (${h.size} / ${h.weight} / ${h.font.split(',')[0]} / ${h.color})`), '');
    if (s.paragraphs.length) md.push('**Copy**', ...s.paragraphs.map(p => `- ${p}`), '');
    if (s.ctas.length) md.push('**CTAs / links**', ...s.ctas.map(c => `- "${c.text}" -> ${c.href || '(button)'} [bg ${c.bg}, text ${c.color}, radius ${c.radius}, ${c.size}/${c.weight}]`), '');
    if (s.images.length) md.push('**Images**', ...s.images.map(i => `- ${i.src} (alt: "${i.alt}", ${i.w}x${i.h})`), '');
    if (s.media.length) md.push('**Media**', ...s.media.map(m => `- ${m.tag}: ${m.src}${m.poster ? ' (poster ' + m.poster + ')' : ''}`), '');
    if (s.forms.length) md.push('**Forms**', ...s.forms.map(f => `- ${f.method.toUpperCase()} ${f.action}: ${f.fields.map(x => `${x.type}${x.name ? ':' + x.name : ''}${x.placeholder ? ' "' + x.placeholder + '"' : ''}${x.required ? '*' : ''}`).join(', ')}`), '');
    if (!s.headings.length && !s.paragraphs.length && s.textSample) md.push('**Text**', '', s.textSample, '');
  }
  md.push('## Footer links', '', ...(data.footerLinks.length ? data.footerLinks.map(l => `- [${l.text}](${l.href})`) : ['(none)']), '');
  md.push('## Third-party scripts', '', ...data.scripts.map(s => `- ${s}`), '', '## Stylesheets', '', ...data.stylesheets.map(s => `- ${s}`), '');
  md.push('## Tracking / pixels (from network log)', '', ...[...new Set(requests.map(r => new URL(r.url).hostname))].filter(h => h !== u.hostname).map(h => `- ${h}`), '');
  md.push('## Downloaded assets', '', ...assetIndex.map(a => `- ${a.file} <- ${a.url} (${a.bytes} B)`), '');
  fs.writeFileSync(path.join(outDir, 'blueprint.md'), md.join('\n'));

  console.log('Done. Output in', outDir);
  console.log('Sections:', data.sections.length, '| Assets:', assetIndex.length, '| Requests:', requests.length);
})().catch(e => { console.error(e); process.exit(1); });
