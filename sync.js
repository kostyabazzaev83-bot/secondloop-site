/* =========================================================
   second Loop — синхронизация Telegram-канала с сайтом
   запуск: node sync.js
   ========================================================= */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const ROOT = __dirname;
const SITE = path.join(ROOT, 'site');
const IMG = path.join(SITE, 'img');
const LOG = path.join(ROOT, 'sync.log');
const STATE = path.join(ROOT, 'sync-state.json');
const CHANNEL = 'secondLoopp';
const DOMAIN = 'secondloop.surge.sh';
const DRY = process.argv.includes('--dry');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

function log(...a) {
  const line = `[${new Date().toISOString()}] ${a.join(' ')}`;
  console.log(line);
  try { fs.appendFileSync(LOG, line + '\n'); } catch (e) {}
}

/* ── сеть ──────────────────────────────────────────────── */

async function getHTML(url) {
  const r = await fetch(url, { headers: { 'user-agent': UA, 'accept-language': 'ru,en;q=0.9' } });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.text();
}

function parsePage(html) {
  const blocks = html.split('tgme_widget_message_wrap').slice(1);
  const posts = [];
  for (const b of blocks) {
    const m = b.match(/data-post="secondLoopp\/(\d+)"/);
    if (!m) continue;
    const id = parseInt(m[1], 10);
    const textRaw = (b.match(/class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/) || [])[1] || '';
    const text = textRaw
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&#33;/g, '!')
      .trim();
    const photos = [...b.matchAll(/background-image:url\('([^']+)'\)/g)]
      .map(x => x[1]).filter(u => u.includes('telesco.pe'));
    posts.push({ id, text, photos });
  }
  return posts;
}

/* ── парсер поста ──────────────────────────────────────── */

const TRANSLIT = {
  а:'a',б:'b',в:'v',г:'g',д:'d',е:'e',ё:'e',ж:'zh',з:'z',и:'i',й:'y',к:'k',л:'l',м:'m',н:'n',
  о:'o',п:'p',р:'r',с:'s',т:'t',у:'u',ф:'f',х:'h',ц:'c',ч:'ch',ш:'sh',щ:'sch',ъ:'',ы:'y',ь:'',э:'e',ю:'yu',я:'ya'
};

function slugify(str) {
  return String(str).toLowerCase()
    .split('').map(c => TRANSLIT[c] !== undefined ? TRANSLIT[c] : c).join('')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

function detectCat(title, desc) {
  const s = (title + ' ' + desc).toLowerCase();
  if (/bracelet|браслет|кольц|цепочк|кулон|подвеск|ремень|belt|шапк|кепк|beanie|cap\b|очки|glasses|sunglass|сумк|bag\b|рюкзак|кошел|wallet|аксессуар|украшен|accessor|шарф|scarf|перчат|glove|носк|socks|колье|necklace|earring|серьг|пирсинг|часы|watch/i.test(s)) return 'acc';
  if (/sneaker|runner|track|force|air ?max|jordan|dunk|yeezy|new balance|asics|nike|adidas|puma|salomon|boots|лофер|кроссов|кед|туфл|сандал|обувь/i.test(s)) return 'shoes';
  if (/jeans|pants|trousers|джинс|штаны|брюк|шорт|карго|юбк/i.test(s)) return 'bottom';
  return 'outer';
}

function parseProduct(post) {
  if (!post.text || !post.photos.length) return null;

  // кодовое слово: на сайт попадают только посты, где есть «НОВИНКА» заглавными буквами
  if (!post.text.includes('НОВИНКА')) return null;

  const text = post.text
    .replace(/\r/g, '')
    .replace(/НОВИНКА/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // цена
  const priceM = text.match(/Цена\s*[:\-–—]?\s*(\d[\d\s.,  ]{2,})/i);
  if (!priceM) return null;
  const price = parseInt(priceM[1].replace(/\D/g, ''), 10);
  if (!price || price < 100) return null;

  const noise = l =>
    /SECOND LOOP/i.test(l) ||
    /По вопросам покупки/i.test(l) ||
    /@ntarewq/i.test(l) ||
    /FIND IT\. GET IT\. WEAR IT/i.test(l) ||
    /AUTHENTIC STREETWEAR/i.test(l) ||
    /BUY\s*[·•]\s*SELL/i.test(l) ||
    /^ДЕТАЛИ\s*:?\s*$/i.test(l) ||
    /^Цена\s*[:\-–—]?\s*[\d\s.,  ]+₽?\s*$/i.test(l);

  let lines = text.split('\n').map(l => l.trim()).filter(l => l && !noise(l));

  // убираем эмодзи из заголовка
  const stripEmoji = s => s.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{2B00}-\u{2BFF}]/gu, '').replace(/\s+/g, ' ').trim();

  let title = '';
  const descLines = [];
  const specs = [];
  const DETAIL_KEYS = /^(?:—|-|•)?\s*(размер|размеры|цвет|состояние|конд|комплектация|материал|плотность|оригинал|минусы|тип|крой|сезон|мех|бренд|модель|дополнительно|пол|ткань)(?=[\s:.,]|$)/iu;
  const SIZES_LINE = /^[XSML]{1,3}\s*[,/]\s*[XSML]{1,3}(\s*[,/]\s*[XSML]{1,3})*$/i;

  for (let raw of lines) {
    const l = stripEmoji(raw.replace(/^[—\-•]\s*/, '').trim());
    if (!l) continue;

    if (DETAIL_KEYS.test(l)) {
      const m = l.match(/^([^:]+):\s*(.+)$/);
      if (m) {
        const k = m[1].trim();
        const v = m[2].trim();
        const key = /^размер$/i.test(k) ? 'Размер' : /^размеры$/i.test(k) ? 'Размеры' : k.charAt(0).toUpperCase() + k.slice(1);
        specs.push([key, v]);
      } else if (/^оригинал/i.test(l)) {
        specs.push(['Оригинал', 'Да']);
      } else if (/^конд/i.test(l)) {
        specs.push(['Состояние', l.replace(/^конд(иция)?\s*/i, '').trim()]);
      } else {
        specs.push(['Детали', stripEmoji(l)]);
      }
      continue;
    }

    if (SIZES_LINE.test(l)) {
      specs.push(['Размеры', l.replace(/\s*,\s*/g, ' / ').toUpperCase()]);
      continue;
    }

    if (!title) {
      if (l.length <= 70) { title = l; continue; }
      const dash = l.match(/^(.{3,70}?)\s+[—–-]\s+(.+)$/);
      if (dash) { title = dash[1].trim(); descLines.push(dash[2].trim()); continue; }
      title = l.split(/\s+/).slice(0, 6).join(' ');
      descLines.push(l);
      continue;
    }
    descLines.push(l);
  }

  if (!title) title = 'Item ' + post.id;

  let desc = descLines.join(' ').replace(/\s+/g, ' ').trim();
  desc = desc.replace(/Оригинал\s*✅?/gi, '').replace(/\s{2,}/g, ' ').trim();
  if (desc) desc = desc.charAt(0).toUpperCase() + desc.slice(1);
  if (!desc) desc = title + ' — оригинальная вещь из наличия second Loop.';

  // дедуп спеков
  const seenK = new Set();
  const specsClean = specs
    .map(([k, v]) => [k, String(v).replace(/\.$/, '').trim()])
    .filter(([k]) => { if (seenK.has(k)) return false; seenK.add(k); return true; });
  if (!specsClean.length) specsClean.push(['Наличие', 'В наличии']);

  const cat = detectCat(title, desc);
  const baseSlug = slugify(title) || ('item-' + post.id);

  return { title, desc, specs: specsClean, price, cat, baseSlug };
}

/* ── фото ──────────────────────────────────────────────── */

async function download(url, file) {
  const r = await fetch(url, { headers: { 'user-agent': UA } });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length < 5000) throw new Error('too small');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
}

/* ── основная логика ───────────────────────────────────── */

async function main() {
  const productsFile = path.join(SITE, 'products.json');
  const photosFile = path.join(SITE, 'photos.json');

  const products = JSON.parse(fs.readFileSync(productsFile, 'utf8'));
  const state = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : { lastSeen: 0 };

  const knownIds = new Set(products.map(p => p.tgPost).filter(Boolean));
  const maxKnown = Math.max(0, ...knownIds, state.lastSeen || 0);

  // собираем посты: листаем назад, пока не дойдём до известных
  let all = [];
  let before = null;
  for (let page = 0; page < 30; page++) {
    const url = `https://t.me/s/${CHANNEL}` + (before ? `?before=${before}` : '');
    const html = await getHTML(url);
    const posts = parsePage(html);
    if (!posts.length) break;
    all = all.concat(posts);
    const minId = Math.min(...posts.map(p => p.id));
    if (minId <= maxKnown) break;
    before = minId;
  }

  // уникальные, по возрастанию id
  const byId = new Map();
  for (const p of all) if (!byId.has(p.id)) byId.set(p.id, p);
  const posts = [...byId.values()].sort((a, b) => a.id - b.id);

  let added = 0;
  for (const post of posts) {
    if (knownIds.has(post.id)) continue;
    if (post.id <= (state.lastSeen || 0) && !knownIds.has(post.id)) { /* всё равно пробуем распарсить */ }

    const parsed = parseProduct(post);
    if (DRY) {
      if (parsed) log('DRY', post.id, JSON.stringify(parsed));
      else log('DRY skip', post.id, JSON.stringify(post.text.slice(0, 60)));
      continue;
    }
    if (!parsed) continue;

    // уникальный slug
    let slug = parsed.baseSlug;
    let n = 2;
    while (products.some(p => p.slug === slug) || fs.existsSync(path.join(IMG, slug))) {
      slug = parsed.baseSlug + '-' + n++;
    }

    // фото
    const dir = path.join(IMG, slug);
    fs.mkdirSync(dir, { recursive: true });
    let count = 0;
    for (let i = 0; i < post.photos.length; i++) {
      const file = path.join(dir, String(i + 1).padStart(2, '0') + '.jpg');
      try {
        await download(post.photos[i], file);
        count++;
      } catch (e) {
        log('  фото не скачалось', post.id, i + 1, e.message);
      }
    }
    if (!count) { fs.rmSync(dir, { recursive: true, force: true }); continue; }

    const product = {
      slug,
      tgPost: post.id,
      name: parsed.title,
      cat: parsed.cat,
      price: parsed.price,
      isNew: true,
      desc: parsed.desc,
      specs: parsed.specs
    };

    products.unshift(product);
    knownIds.add(post.id);
    added++;
    log('+ новый товар:', product.name, '|', product.price, '₽ |', slug, '| фото:', count);
  }

  // isNew — у 4 самых свежих по tgPost
  const sorted = [...products].sort((a, b) => (b.tgPost || 0) - (a.tgPost || 0));
  const fresh = new Set(sorted.slice(0, 4).map(p => p.slug));
  for (const p of products) { if (fresh.has(p.slug)) p.isNew = true; else delete p.isNew; }

  const maxPost = Math.max(maxKnown, ...posts.map(p => p.id));

  if (added > 0) {
    fs.writeFileSync(productsFile, JSON.stringify(products, null, 2));

    // photos.json
    const manifest = {};
    for (const dir of fs.readdirSync(IMG)) {
      const full = path.join(IMG, dir);
      if (!fs.statSync(full).isDirectory()) continue;
      const files = fs.readdirSync(full).filter(f => f.endsWith('.jpg')).sort();
      if (files.length) manifest[dir] = files.map(f => `img/${dir}/${f}`);
    }
    fs.writeFileSync(photosFile, JSON.stringify(manifest, null, 2));
  }

  // деплоим, если изменились данные сайта (новый товар, правки products.json и т.п.)
  const crypto = require('crypto');
  const h = crypto.createHash('sha1');
  for (const f of ['products.json', 'photos.json', 'index.html', 'app.js', 'styles.css', 'fonts.css']) {
    try { h.update(fs.readFileSync(path.join(SITE, f))); } catch (e) {}
  }
  try {
    for (const dir of fs.readdirSync(IMG).sort()) {
      const files = fs.readdirSync(path.join(IMG, dir)).filter(f => f.endsWith('.jpg')).sort();
      h.update(dir + ':' + files.join(','));
    }
  } catch (e) {}
  const siteHash = h.digest('hex');

  if (added > 0 || siteHash !== state.deployedHash) {
    log('деплой на', DOMAIN, '...');
    const surgeCmd = path.join(process.env.APPDATA || '', 'npm', 'surge.cmd');
    const surgeBin = process.platform === 'win32' && fs.existsSync(surgeCmd) ? `"${surgeCmd}"` : 'surge';
    try {
      execSync(`${surgeBin} ./site ${DOMAIN}`, { cwd: ROOT, shell: true, encoding: 'utf8', timeout: 180000 });
      state.deployedHash = siteHash;
      log('деплой ok');
    } catch (e) {
      log('ОШИБКА деплоя:', (e.stdout || '') + (e.stderr || '') + e.message);
    }
  } else if (maxPost !== (state.lastSeen || 0)) {
    log('новых товаров нет, последний пост:', maxPost);
  }

  if (maxPost > (state.lastSeen || 0)) state.lastSeen = maxPost;
  fs.writeFileSync(STATE, JSON.stringify(state));

  log('готово: товаров', products.length, '| добавлено', added);
}

if (require.main === module) {
  main().catch(e => { log('FATAL', e.stack || e.message); process.exit(1); });
}

module.exports = { parseProduct, slugify, detectCat };
