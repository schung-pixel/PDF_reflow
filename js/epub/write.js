// 리플로우한 결과를 EPUB 파일로 묶는다.
import { writer } from './zip.js';
import { stitch } from '../reflow/layout.js';
import { renderPage, cropOf } from '../render.js';

const WIDE = 6; // 열이 이만큼 되는 표는 좁은 화면에서 잘리므로 그림으로 넣는다.
const CHAPTER = 250; // 큰 제목이 없어도 이만큼 모이면 파일을 나눈다.

// XML에 쓸 수 없는 글자(제어 문자, 짝 없는 대리 문자)를 빼고 바꾼다.
const esc = (s) => s.replace(/[^\t\n\r\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
  .replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const inline = (runs) => runs.map((r) => {
  const part = r.sup ? `<sup>${esc(r.text.trim())}</sup>` : r.sub ? `<sub>${esc(r.text.trim())}</sub>` : esc(r.text);
  return r.bold && r.text.trim() ? `<b>${part}</b>` : part;
}).join('');
const plain = (runs) => runs.filter((r) => !r.sup).map((r) => r.text).join('').replace(/\s+/g, ' ').trim();
const columns = (rows) => Math.max(...rows.map((r) => r.reduce((n, c) => n + (c.cs || 1), 0)));

const page = (title, body, lang) => `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${lang}" lang="${lang}">
<head><meta charset="utf-8"/><title>${esc(title)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
<body>
${body}
</body>
</html>`;

const STYLE = `body { line-height: 1.6; word-break: keep-all; overflow-wrap: break-word; }
h2, h3, h4 { line-height: 1.35; }
img { max-width: 100%; height: auto; }
figure { margin: 1em 0; text-align: center; }
table { border-collapse: collapse; width: 100%; font-size: .85em; }
td { border: 1px solid #999; padding: .25em .4em; vertical-align: top; }
.small, aside { font-size: .85em; }
`;

const jpeg = (canvas) => new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('그림을 만들지 못했습니다.'))), 'image/jpeg', 0.85));

// 모든 쪽을 처리한다. 그림은 쪽을 그린 김에 바로 잘라 둔다.
async function collect(doc, onPage, cancelled) {
  const blocks = [], images = [];
  const keep = async (canvas) => {
    const name = `images/${images.length + 1}.jpg`;
    images.push({ name, blob: await jpeg(canvas) });
    canvas.width = canvas.height = 0;
    return name;
  };
  let unread = 0;
  for (let num = 1; num <= doc.pdf.numPages; num++) {
    if (cancelled()) return null;
    onPage(num);
    const found = await doc.blocks(num);
    // 건너뛰기로 했으면 나머지 쪽을 만들지 않고 바로 그친다.
    if (found[0]?.reason === '글자를 인식하지 않은 쪽') throw new Error('글자를 인식하지 않은 쪽이 있습니다. 다시 저장하면 인식할지 묻습니다.');
    if (found[0]?.retry) unread++;
    let rendered = null;
    for (const b of found) {
      const asImage = b.type === 'figure' || (b.type === 'table' && columns(b.rows) >= WIDE && b.x1 > b.x0);
      if (asImage) {
        rendered ??= await renderPage(doc.pdf, num, 1600);
        b.image = await keep(cropOf(rendered, b));
        b.alt = `${num}쪽의 ${b.type === 'table' || b.kind === 'table' ? '표' : '그림'}`;
      } else if (b.type === 'original') {
        const whole = await renderPage(doc.pdf, num, 1200);
        b.image = await keep(whole.canvas);
        b.alt = `${num}쪽 원본`;
      }
      b.page ??= num;
      blocks.push(b);
    }
    if (rendered) rendered.canvas.width = rendered.canvas.height = 0;
  }
  // 그림으로만 찬 파일을 성공이라고 내놓지 않는다.
  if (unread) throw new Error(`${unread}쪽의 글자를 인식하지 못했습니다. 인터넷 연결을 확인하고 다시 해 주세요.`);
  return { blocks: stitch(blocks, doc.spacing), images };
}

function markup(b) {
  if (b.image) return `<figure><img src="${b.image}" alt="${esc(b.alt)}"/></figure>`;
  if (b.type === 'heading') return `<h${b.level}>${inline(b.runs)}</h${b.level}>`;
  if (b.type === 'p') return `<p${b.small ? ' class="small"' : ''}>${inline(b.runs)}</p>`;
  if (b.type === 'footnotes') return `<aside epub:type="footnotes">${b.notes.map((n) => `<p>${inline(n.runs)}</p>`).join('')}</aside>`;
  if (b.type === 'table') {
    const rows = b.rows.map((r) => `<tr>${r.map((c) => `<td${c.rs > 1 ? ` rowspan="${c.rs}"` : ''}${c.cs > 1 ? ` colspan="${c.cs}"` : ''}>${inline(c.runs)}</td>`).join('')}</tr>`);
    return `<table><tbody>${rows.join('')}</tbody></table>`;
  }
  return '';
}

async function outlineEntries(pdf) {
  const entries = [];
  const walk = async (nodes, depth) => {
    for (const node of nodes) {
      try {
        const dest = typeof node.dest === 'string' ? await pdf.getDestination(node.dest) : node.dest;
        if (dest) {
          const num = (typeof dest[0] === 'object' ? await pdf.getPageIndex(dest[0]) : dest[0]) + 1;
          entries.push({ title: node.title, page: num, depth });
        }
      } catch (e) { console.error(e); }
      if (node.items?.length && depth < 2) await walk(node.items, depth + 1);
    }
  };
  await walk((await pdf.getOutline()) ?? [], 0);
  return entries;
}

// 만든 EPUB을 돌려준다. 도중에 cancelled()가 참이 되면 null.
export async function makeEpub(doc, title, onPage, cancelled) {
  const collected = await collect(doc, onPage, cancelled);
  if (!collected) return null;
  const { blocks, images } = collected;
  const sample = blocks.slice(0, 200).map((b) => (b.runs ? plain(b.runs) : '')).join('');
  const lang = (sample.match(/[가-힣]/g)?.length ?? 0) > sample.length * 0.2 ? 'ko' : 'en';

  // 파일 나누기와 차례 만들기. 쪽이 시작하는 곳에 표시를 남긴다.
  const chapters = [], headings = [], pageAt = new Map();
  let chapter = null, last = 0;
  for (const b of blocks) {
    if (!chapter || (chapter.length >= 8 && b.type === 'heading' && b.level === 2) || chapter.length >= CHAPTER) chapters.push(chapter = []);
    const file = `c${chapters.length}.xhtml`;
    let mark = '';
    if (b.page > last) {
      last = b.page;
      mark = `<span id="p${b.page}"></span>`;
      pageAt.set(b.page, `${file}#p${b.page}`);
    }
    if (b.type === 'heading' && b.level <= 3 && !b.image) {
      const id = `h${headings.length + 1}`;
      headings.push({ title: plain(b.runs), href: `${file}#${id}`, depth: b.level - 2 });
      chapter.push(`${mark}${markup(b).replace(/^<h(\d)>/, `<h$1 id="${id}">`)}`);
    } else chapter.push(`${mark}${markup(b)}`);
  }
  if (!chapters.length) chapters.push([`<p>${esc(title)}</p>`]);

  // PDF에 차례가 있으면 그것이 더 정확하다.
  const nearest = (num) => { for (let p = num; p > 0; p--) if (pageAt.has(p)) return pageAt.get(p); return 'c1.xhtml'; };
  const outline = (await outlineEntries(doc.pdf)).map((e) => ({ title: e.title, href: nearest(e.page), depth: e.depth }));
  const toc = (outline.length ? outline : headings).filter((e) => esc(e.title ?? '').trim());
  if (!toc.length) toc.push({ title, href: 'c1.xhtml', depth: 0 });
  // 차례의 깊이는 한 번에 한 단계씩만 깊어질 수 있다.
  let depth = -1;
  for (const e of toc) depth = e.depth = Math.min(Math.max(0, e.depth), depth + 1);

  const list = (from) => {
    let html = '<ol>', i = from;
    const level = toc[from].depth;
    while (i < toc.length && toc[i].depth >= level) {
      const e = toc[i++];
      let inner = '';
      if (i < toc.length && toc[i].depth > level) [inner, i] = list(i);
      html += `<li><a href="${e.href}">${esc(e.title)}</a>${inner}</li>`;
    }
    return [`${html}</ol>`, i];
  };
  const nav = page(title, `<nav epub:type="toc"><h2>${lang === 'ko' ? '차례' : 'Contents'}</h2>${list(0)[0]}</nav>`, lang);
  const uid = `urn:uuid:${crypto.randomUUID()}`;
  // 같은 곳을 가리키는 항목은 순서 번호도 같아야 한다.
  const order = new Map([...new Set(toc.map((e) => e.href))].map((href, i) => [href, i + 1]));
  const ncx = `<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="${uid}"/></head>
<docTitle><text>${esc(title)}</text></docTitle><navMap>
${toc.map((e, i) => `<navPoint id="n${i + 1}" playOrder="${order.get(e.href)}"><navLabel><text>${esc(e.title)}</text></navLabel><content src="${e.href}"/></navPoint>`).join('\n')}
</navMap></ncx>`;
  const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="uid">${uid}</dc:identifier><dc:title>${esc(title)}</dc:title><dc:language>${lang}</dc:language>
<meta property="dcterms:modified">${new Date().toISOString().slice(0, 19)}Z</meta>
</metadata>
<manifest>
<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
<item id="css" href="style.css" media-type="text/css"/>
${chapters.map((_, i) => `<item id="c${i + 1}" href="c${i + 1}.xhtml" media-type="application/xhtml+xml"/>`).join('\n')}
${images.map((im, i) => `<item id="i${i + 1}" href="${im.name}" media-type="image/jpeg"/>`).join('\n')}
</manifest>
<spine toc="ncx">${chapters.map((_, i) => `<itemref idref="c${i + 1}"/>`).join('')}</spine>
</package>`;

  const zip = writer();
  await zip.add('mimetype', 'application/epub+zip', false); // 맨 앞에 압축 없이 둔다(규격).
  await zip.add('META-INF/container.xml', `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`);
  await zip.add('OEBPS/content.opf', opf);
  await zip.add('OEBPS/nav.xhtml', nav);
  await zip.add('OEBPS/toc.ncx', ncx);
  await zip.add('OEBPS/style.css', STYLE);
  for (const [i, c] of chapters.entries()) await zip.add(`OEBPS/c${i + 1}.xhtml`, page(title, c.join('\n'), lang));
  for (const im of images) await zip.add(`OEBPS/${im.name}`, im.blob, false);
  return zip.blob('application/epub+zip');
}
