// EPUB 읽기. 책 안의 HTML은 믿지 않는다: 스크립트와 꾸밈은 버리고, 허용한 요소만 새로 만든다.
import { tone } from '../tone.js';
import { reader as unzip } from './zip.js';
import { emphasis, mark, parseRules } from './emphasis.js';

// 책의 꾸밈 가운데 굵게, 기울임, 밑줄만 쓴다(emphasis.js). 글자 크기 같은 태그는 글만 남긴다.
// 취소선과 위아래 첨자는 빼면 뜻이 달라져 남긴다.
const KEEP = new Set(('p h1 h2 h3 h4 h5 h6 div span a s sup sub br hr ul ol li dl dt dd blockquote pre code kbd table thead tbody tfoot tr td th ' +
  'caption figure figcaption img ruby rt rp section article aside nav q').split(' '));
// 다른 이름으로 바꿔 옮기는 태그. 제목 크기는 PDF 리플로우처럼 h2~h4만 쓴다.
const ALIAS = { h1: 'h2', h5: 'h4', h6: 'h4', del: 's', strike: 's' };
// 앞뒤 글과 줄만 나누는 태그. 덩어리를 늘리면 저장한 읽던 위치가 밀린다.
const OWN_LINE = new Set(['center', 'address']);
const BOXES = new Set('div section article aside nav'.split(' '));
const DROP = new Set('script style link meta title head iframe frame object embed applet form input button select textarea template noscript audio video source canvas base'.split(' '));
const WRAPPERS = new Set('div section article main body'.split(' '));
const BLOCKS = new Set('p h1 h2 h3 h4 h5 h6 div section article aside nav ul ol dl blockquote pre table figure hr'.split(' '));
const BLOCK_SELECTOR = [...BLOCKS].join(',');
// 그 앞뒤에서 줄이 새로 시작하는 태그
const BREAKS = new Set([...BLOCKS, ...'li dd dt tr td th thead tbody tfoot caption figcaption'.split(' ')]);
const IMAGES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif' };
// 글꼴만 뒤섞어 둔 것은 DRM이 아니다.
const FONT_OBFUSCATION = new Set(['http://www.idpf.org/2008/embedding', 'http://ns.adobe.com/pdf/enc#RC']);
// 망가뜨린 파일이 메모리를 다 쓰지 않게 하는 상한
const MAX_NODES = 200000, MAX_TEXT = 8 * 1024 * 1024, MAX_CHAPTERS = 2000, MAX_IMAGES = 500, MAX_IMAGE_BYTES = 128 * 1024 * 1024, MAX_CSS = 512 * 1024;

const xml = (text) => new DOMParser().parseFromString(text, 'application/xml');
const all = (node, name) => [...node.getElementsByTagNameNS('*', name)];

// 책 안의 상대 주소를 ZIP 항목 이름과 앵커로 바꾼다. 바깥 주소는 null.
function resolve(base, href) {
  if (!href || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) return null;
  const url = new URL(href, `http://book/${base.split('/').map(encodeURIComponent).join('/')}`);
  const decode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
  return { path: decode(url.pathname.slice(1)), anchor: decode(url.hash.slice(1)) };
}

export class DrmError extends Error {
  constructor() {
    super('DRM이 걸린 전자책은 열 수 없습니다.');
    this.name = 'DrmError';
  }
}

// 본문의 각주 번호인지. 주석에서 본문으로 돌아가는 번호는 아니다.
function isNoteRef(link) {
  const type = `${link.getAttribute('epub:type') ?? ''} ${link.getAttribute('role') ?? ''}`;
  if (/noteref/.test(type)) return true;
  const label = link.textContent.trim();
  if (/backlink/.test(type) || !/^[\[(]?\s*(\d{1,3}|[¹²³⁰⁴-⁹]+|[①-⑳]|[*†‡§]+|(각?주|註)\s*\d{1,4})\s*[\])]?$/.test(label)) return false;
  // 주석 항목의 맨 앞 번호는 돌아가는 링크다. 대개 종류가 적혀 있지 않다.
  // 링크가 문단(항목)의 맨 앞인지 본다. 괄호나 점 말고 앞선 글이 있으면 본문의 번호다.
  for (let node = link; node.parentElement; node = node.parentElement) {
    for (let before = node.previousSibling; before; before = before.previousSibling) {
      if (before.textContent.replace(/[\s[\]().]/g, '')) return true;
    }
    if (!/^(a|sup|sub|span|em|strong|b|i|small|font)$/.test(node.parentElement.localName)) break;
  }
  return false;
}

// 주석에서 본문으로 돌아가는 화살표
const RETURN = /^\s*([↩↵⏎↑^←]\uFE0E?|돌아가기|back)\s*$/i;
// 주석 번호만 적힌 글
const NUMBER_ONLY = /^[\s[(]*(\d{1,3}|[¹²³⁰⁴-⁹]+|[①-⑳]|[*†‡§]+|(각?주|註)\s*\d{1,4})[\s\]).:]*$/;
const bare = (text) => text.normalize('NFKC').replace(/각?주|註|[[\]().:\s]/g, '');
const tagOf = (e) => e.localName.toLowerCase();
const isBlock = (e) => BREAKS.has(tagOf(e));
// 주석 하나가 시작하는 표시: id가 있고 비었거나 번호뿐인 것. 종이책의 쪽 표시는 아니다.
const named = (e) => e.hasAttribute('id') || e.hasAttribute('name');
const isPageMark = (e) => /pagebreak/.test(`${e.getAttribute('epub:type')} ${e.getAttribute('role')}`) || /^(page|pg)[-_]?\d/i.test(e.getAttribute('id') ?? '');
const startsNote = (e) => named(e) && !isBlock(e) && !isPageMark(e) && (!e.textContent.trim() || NUMBER_ONLY.test(e.textContent));

// 덩어리 안에서 줄(br과 블록의 경계) 맨 앞에 선 표시와, 그 줄이 시작하는 자리
function lineStarts(block, marks) {
  const starts = new Map();
  let at = [block, 0], seen = '';
  const fresh = (node, offset) => { at = [node, offset]; seen = ''; };
  const walk = (node) => {
    node.childNodes.forEach((child, i) => {
      if (child.nodeType === 3) seen += child.data;
      if (child.nodeType !== 1) return;
      // 앞에 여는 괄호만 있으면 줄 맨 앞이다.
      if (marks.has(child) && !/[^\s[\](){}〔【.]/.test(seen)) starts.set(child, at);
      if (tagOf(child) === 'br') return fresh(node, i + 1);
      if (!isBlock(child)) return walk(child);
      fresh(child, 0);
      walk(child);
      fresh(node, i + 1);
    });
  };
  walk(block);
  return starts;
}

// 한 덩어리의 글을 문단으로 나눈다. 돌아가는 링크, 읽지 않는 것, 따로 선 주석 번호는 뺀다.
function lines(node, marker) {
  const copy = node.cloneNode(true);
  for (const e of [...copy.getElementsByTagName('*')]) {
    const name = tagOf(e);
    if (DROP.has(name) || name === 'rt' || name === 'rp' || (name === 'a' && RETURN.test(e.textContent))) e.remove();
  }
  const elements = [...copy.getElementsByTagName('*')];
  // 맨 앞의 글이 번호만 감싼 요소(<sup>1</sup>)면 지운다.
  const own = elements.find((e) => !isBlock(e) && marker && bare(e.textContent) === marker);
  if (own && copy.textContent.trimStart().startsWith(own.textContent.trim())) own.remove();
  for (const e of elements) if (isBlock(e) || tagOf(e) === 'br') { e.before('\u2029'); e.after('\u2029'); }
  return copy.textContent.split('\u2029').map((t) => t.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

// 글 앞의 주석 번호를 지운다. "3년"이나 "1.5배"의 숫자는 번호가 아니다.
function stripNumber(text, marker, loose = true) {
  if (!marker) return text;
  const circled = text.match(/^[①-⑳¹²³⁰⁴-⁹]+/)?.[0];
  if (circled && circled.normalize('NFKC') === marker) return text.slice(circled.length).trim();
  const escaped = marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(`^[\\[(]?\\s*(?:각?주|註)?\\s*${escaped}(?:\\s*[\\])]\\s*[.:]?\\s*|[.:](?!\\d)\\s*${loose ? '|\\s+' : ''}|$)`), '');
}

// id가 가리키는 주석이 담긴 덩어리
function noteBlock(body, target) {
  const doc = body.ownerDocument;
  // 빈 표시 바로 뒤에 문단이 오는 꼴
  if (!isBlock(target) && !target.textContent.trim()) {
    const next = target.nextElementSibling, box = target.parentElement;
    let between = '';
    for (let n = target.nextSibling; n && n !== next; n = n.nextSibling) between += n.textContent;
    if (next && isBlock(next) && !between.trim()) {
      // 표시가 상자의 맨 앞에 있고 상자에 다른 주석이 없으면 상자 전체가 이 주석이다.
      const whole = box !== body && box.firstElementChild === target && box.textContent.trim().startsWith(next.textContent.trim())
        && ![...box.getElementsByTagName('*')].some((e) => e !== target && named(e) && !isPageMark(e) && (isBlock(e) || startsNote(e)));
      return whole ? box : next;
    }
  }
  let block = target;
  while (block !== body && !isBlock(block)) block = block.parentElement;
  if (block === target) return block;
  // 한 문단에 주석이 여럿이면 내 줄부터 다음 주석이 시작하는 줄 앞까지만 쓴다.
  const marks = [...block.getElementsByTagName('*')].filter(startsNote);
  const starts = lineStarts(block, new Set([target, ...marks]));
  const mine = starts.get(target);
  const others = marks.filter((e) => e !== target && !e.contains(target) && !target.contains(e) && starts.has(e) && starts.get(e) !== mine);
  if (!others.length && block !== body) return block;
  const range = doc.createRange(), part = doc.createElementNS('http://www.w3.org/1999/xhtml', 'div');
  if (mine) range.setStart(...mine);
  else range.setStartBefore(target);
  const next = others.find((e) => target.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING);
  if (next) range.setEnd(...starts.get(next));
  else range.setEnd(block, block.childNodes.length);
  part.append(range.cloneContents());
  return part;
}

export async function openBook(blob) {
  const zip = await unzip(blob);
  const textOf = async (name) => {
    if (zip.size(name) > MAX_TEXT) throw new Error('EPUB 안의 글 파일이 너무 큽니다.');
    return zip.text(name);
  };
  const encryption = await textOf('META-INF/encryption.xml');
  if (zip.has('META-INF/rights.xml') || (encryption && all(xml(encryption), 'EncryptionMethod').some((e) => !FONT_OBFUSCATION.has(e.getAttribute('Algorithm'))))) throw new DrmError();
  const container = await textOf('META-INF/container.xml');
  const rootPath = container && all(xml(container), 'rootfile')[0]?.getAttribute('full-path');
  const opfText = rootPath && await textOf(rootPath);
  if (!opfText) throw new Error('EPUB 파일이 아니거나 손상되었습니다.');
  const opf = xml(opfText);

  const items = new Map();
  for (const item of all(opf, 'item')) {
    const to = resolve(rootPath, item.getAttribute('href'));
    if (to) items.set(item.getAttribute('id'), { path: to.path, type: item.getAttribute('media-type') ?? '', props: (item.getAttribute('properties') ?? '').split(/\s+/) });
  }
  const chapters = [...new Set(all(opf, 'itemref').map((r) => items.get(r.getAttribute('idref'))).filter((i) => i && zip.has(i.path)))].slice(0, MAX_CHAPTERS);
  if (!chapters.length) throw new Error('EPUB에 읽을 내용이 없습니다.');
  const indexOf = new Map(chapters.map((c, i) => [c.path, i + 1]));
  const types = new Map([...items.values()].map((i) => [i.path, i.type]));
  const sizes = chapters.map((c) => Math.max(1, zip.size(c.path)));
  const total = sizes.reduce((a, b) => a + b, 0);

  // 차례: EPUB 3의 nav를 먼저, 없으면 EPUB 2의 NCX.
  const toc = [];
  const add = (title, base, href, depth) => {
    const to = resolve(base, href);
    const chapter = to && indexOf.get(to.path);
    title = title.replace(/\s+/g, ' ').trim();
    if (chapter && title && toc.length < 3000) toc.push({ title, chapter, anchor: to.anchor, depth: Math.min(depth, 3) });
  };
  const nav = [...items.values()].find((i) => i.props.includes('nav'));
  const navText = nav && await textOf(nav.path);
  if (navText) {
    const doc = xml(navText);
    const navs = all(doc, 'nav');
    const root = navs.find((n) => [...n.attributes].some((a) => a.localName === 'type' && a.value.includes('toc'))) ?? navs[0];
    const walk = (list, depth) => {
      for (const li of [...list.children].filter((c) => c.localName === 'li')) {
        const a = [...li.children].find((c) => c.localName === 'a');
        if (a) add(a.textContent, nav.path, a.getAttribute('href'), depth);
        const sub = [...li.children].find((c) => c.localName === 'ol');
        if (sub && depth < 6) walk(sub, depth + 1);
      }
    };
    const first = root && all(root, 'ol')[0];
    if (first) walk(first, 0);
  }
  if (!toc.length) {
    const ncx = [...items.values()].find((i) => i.type === 'application/x-dtbncx+xml');
    const ncxText = ncx && await textOf(ncx.path);
    if (ncxText) {
      const walk = (parent, depth) => {
        for (const p of [...parent.children].filter((c) => c.localName === 'navPoint')) {
          add(all(p, 'text')[0]?.textContent ?? '', ncx.path, all(p, 'content')[0]?.getAttribute('src'), depth);
          if (depth < 6) walk(p, depth + 1);
        }
      };
      const map = all(xml(ncxText), 'navMap')[0];
      if (map) walk(map, 0);
    }
  }

  const parse = (n) => parseFile(chapters[n - 1].path);
  async function parseFile(path) {
    const text = await textOf(path) ?? '';
    let doc = new DOMParser().parseFromString(text, 'application/xhtml+xml');
    // XML로 읽히지 않는 책은 HTML로 읽는다.
    if (doc.getElementsByTagName('parsererror').length) doc = new DOMParser().parseFromString(text, 'text/html');
    return all(doc, 'body')[0] ?? doc.documentElement;
  }

  // 그 장이 쓰는 CSS. 장마다 같은 파일을 쓰는 책이 많아 마지막 것을 남겨 둔다.
  let lastCss = '', lastRules = new Map();
  async function rulesOf(base, doc) {
    let css = '';
    for (const node of doc.querySelectorAll('link, style')) {
      if (css.length >= MAX_CSS) break;
      const media = node.getAttribute('media');
      if (media && !matchMedia(media).matches) continue; // 인쇄용 CSS는 뺀다.
      if (node.localName === 'style') css += `${node.textContent}\n`;
      else if (/stylesheet/i.test(node.getAttribute('rel') ?? '')) {
        const to = resolve(base, node.getAttribute('href'));
        if (to && zip.has(to.path) && zip.size(to.path) <= MAX_CSS) css += `${await zip.text(to.path)}\n`;
      }
    }
    css = css.slice(0, MAX_CSS);
    if (css !== lastCss) { lastCss = css; lastRules = parseRules(css); }
    return lastRules;
  }

  // 원본 노드를 안전한 새 노드로 옮긴다. 속성은 필요한 것만 다시 적는다.
  function copy(source, into, context, depth, outer) {
    if (context.count++ > MAX_NODES || depth > 60) return;
    if (source.nodeType === 3 || source.nodeType === 4) return void into.append(mark(source.data, outer));
    if (source.nodeType !== 1) return;
    let name = source.localName.toLowerCase();
    if (DROP.has(name)) return;
    const base = context.base;
    // 표지에 흔한 SVG 그림은 그림만 꺼낸다.
    if (name === 'svg') {
      for (const image of all(source, 'image')) {
        const href = image.getAttribute('href') ?? image.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
        picture(into, context, resolve(base, href), '');
      }
      return;
    }
    if (name === 'img') return void picture(into, context, resolve(base, source.getAttribute('src')), source.getAttribute('alt') ?? '');
    const marks = emphasis(source, context.rules, outer);
    name = ALIAS[name] ?? name;
    let node = into;
    if (KEEP.has(name)) {
      let link = null;
      if (name === 'a') {
        const href = source.getAttribute('href');
        const to = href && resolve(base, href);
        const chapter = to && indexOf.get(to.path);
        if (chapter) link = `${chapter}#${to.anchor}`;
        else name = 'span'; // 바깥으로 나가는 링크는 글만 남긴다.
      }
      node = document.createElement(name);
      if (link) {
        node.dataset.go = link;
        // 읽던 자리를 옮기지 않고 잠깐 보는 링크. ref는 책이 주석 번호라고 적어 둔 것.
        if (isNoteRef(source)) node.dataset.note = /noteref/.test(`${source.getAttribute('epub:type')} ${source.getAttribute('role')}`) ? 'ref' : '';
        node.setAttribute('role', 'link');
        node.tabIndex = 0;
      }
      for (const key of ['colspan', 'rowspan']) {
        const v = Number(source.getAttribute(key));
        if (v > 1 && v < 1000) node.setAttribute(key, v);
      }
      // id를 그대로 쓰면 앱의 요소와 겹칠 수 있어 data 속성에 둔다.
      const id = source.getAttribute('id') ?? source.getAttribute('name');
      if (id) node.dataset.anchor = id;
      if (name === 'table') {
        const scroll = document.createElement('div');
        scroll.className = 'table-scroll book-table';
        scroll.append(node);
        into.append(scroll);
      } else into.append(node);
    } else if (source.getAttribute('id')) {
      node = document.createElement('span');
      node.dataset.anchor = source.getAttribute('id');
      into.append(node);
    }
    const line = OWN_LINE.has(name) && ![...source.children].some((c) => BLOCKS.has(c.localName));
    if (line) node.append(document.createElement('br'));
    for (const child of source.childNodes) copy(child, node, context, depth + 1, marks);
    if (line) node.append(document.createElement('br'));
    if (name === 'table') cells(node);
  }

  // PDF 리플로우의 표처럼 첫 줄과 앞의 두 열에 이름을 붙인다. 크게 볼 때 고정하는 데 쓴다.
  function cells(table) {
    const spanned = table.querySelector('[colspan], [rowspan]');
    [...table.rows].forEach((row, r) => [...row.cells].forEach((cell, c) => {
      if (r === 0) cell.classList.add('r0');
      // 열이 적으면 고정하지 않는다. 한 열짜리 표는 좁아진다.
      if (!spanned && c < 2 && (c + 1) * 2 <= row.cells.length) cell.classList.add(`c${c}`);
    }));
  }

  function picture(into, context, to, alt) {
    const type = to && (types.get(to.path) || IMAGES[to.path.split('.').pop().toLowerCase()]);
    if (!to || !zip.has(to.path) || !Object.values(IMAGES).includes(type)) return;
    const img = document.createElement('img');
    img.alt = alt;
    into.append(img);
    context.images.push({ img, path: to.path, type });
  }

  // 감싸기만 하는 상자는 벗겨, 읽던 위치를 문단 단위로 잡을 수 있게 한다.
  function flatten(node, out) {
    for (const child of [...node.childNodes]) {
      const tag = child.nodeType === 1 ? child.localName : '';
      // 표를 감싼 상자는 옆으로 밀어 보는 데 필요해 벗기지 않는다.
      if (WRAPPERS.has(tag) && !child.classList.contains('book-table') && [...child.children].some((c) => BLOCKS.has(c.localName))) {
        if (child.dataset.anchor) {
          const mark = document.createElement('div');
          mark.dataset.anchor = child.dataset.anchor;
          out.push(mark);
        }
        flatten(child, out);
      } else if (BLOCKS.has(tag) || child.classList?.contains('book-table')) out.push(child);
      // 모으던 문단 안의 빈칸은 버리지 않는다. 낱말이 붙는다.
      else if (child.nodeType === 1 || child.textContent.trim() || out.at(-1)?.classList.contains('loose')) {
        // 상자 밖의 글과 낱개 요소는 한 문단으로 모은다.
        if (!out.at(-1)?.classList.contains('loose')) {
          const p = document.createElement('div');
          p.className = 'loose';
          out.push(p);
        }
        out.at(-1).append(child);
      }
    }
    return out;
  }

  // 빈 줄과 줄 앞머리의 빈칸으로 만든 모양을 없앤다. 글자만 지우므로 저장한 주석의 글자 순서는 그대로다.
  // 코드의 들여쓰기와 빈 줄은 뜻이 있어 그대로 둔다.
  function trimLines(node, line) {
    if (!node.querySelector(BLOCK_SELECTOR) && node.querySelector('code, kbd') && node.querySelector('br')) return;
    for (const child of [...node.childNodes]) {
      if (child.nodeType === 3) {
        if (line.start) child.data = child.data.replace(/^\s+/, '');
        if (child.data) line.start = false;
      } else if (child.localName === 'br') {
        if (line.start) child.remove();
        else line.start = true;
      } else if (['img', 'code', 'kbd'].includes(child.localName)) line.start = false;
      else if (BREAKS.has(child.localName)) {
        line.start = true;
        if (child.localName !== 'pre') trimLines(child, line);
        line.start = true;
      } else trimLines(child, line);
    }
  }

  // 문단을 div로 쓴 책도 p와 같은 간격과 정렬이 되게 하고, 빈 문단은 접는다. 상자 안쪽까지 본다.
  // 빈 문단을 지우지 않는 것은 저장한 읽던 위치가 덩어리 순서를 쓰기 때문이다.
  function paragraph(node) {
    if (node.localName === 'pre') return node;
    for (const child of [...node.children]) {
      const made = paragraph(child);
      if (made !== child) child.replaceWith(made);
    }
    const written = node.textContent.trim() || node.matches('img, hr, table') || node.querySelector('img, hr, table');
    let p = node;
    if (BOXES.has(node.localName) && written && !node.querySelector(BLOCK_SELECTOR)) {
      p = document.createElement('p');
      Object.assign(p.dataset, node.dataset);
      p.append(...node.childNodes);
    }
    if (!written && (BOXES.has(p.localName) || /^(p|h\d)$/.test(p.localName))) p.classList.add('blank');
    return p;
  }

  function tidy(node) {
    if (node.localName !== 'pre') trimLines(node, { start: true });
    return paragraph(node);
  }

  // styled가 아니면 책의 CSS를 읽지 않는다. 글만 필요할 때 쓴다.
  async function build(n, styled = true) {
    const context = { base: chapters[n - 1].path, count: 0, images: [], rules: new Map() };
    const holder = document.createElement('div');
    const body = await parse(n);
    if (styled) context.rules = await rulesOf(context.base, body.ownerDocument);
    // html과 body에 적은 것도 그 장 전체에 물려준다.
    let root = {};
    for (const node of [body.ownerDocument.documentElement, body]) root = emphasis(node, context.rules, root);
    for (const child of body.childNodes) copy(child, holder, context, 0, root);
    const nodes = flatten(holder, []).map(tidy);
    if (context.count > MAX_NODES) {
      const note = document.createElement('p');
      note.className = 'note';
      note.textContent = '이 장은 너무 길어 뒷부분을 생략했습니다.';
      nodes.push(note);
    }
    nodes.forEach((node, i) => { node.dataset.at = i / nodes.length; });
    return { nodes, images: context.images };
  }

  // 서재에 보이는 표지 그림. 책이 정해 둔 것, 이름이 표지인 것, 첫 장의 그림 하나 순서로 찾고 없으면 null.
  async function cover() {
    const usable = (path) => (path && zip.has(path) && types.get(path)?.startsWith('image/') ? path : null);
    // 그 화면에 그린 그림들과 글의 길이
    const drawnIn = async (path) => {
      const body = await parseFile(path);
      const drawn = [...all(body, 'img'), ...all(body, 'image')];
      const href = drawn[0] && (drawn[0].getAttribute('src') ?? drawn[0].getAttribute('href') ?? drawn[0].getAttributeNS('http://www.w3.org/1999/xlink', 'href'));
      return { first: usable(resolve(path, href)?.path), count: drawn.length, length: body.textContent.trim().length };
    };
    const meta = all(opf, 'meta').find((m) => m.getAttribute('name') === 'cover')?.getAttribute('content');
    let path = usable([...items.values()].find((i) => i.props.includes('cover-image'))?.path) ?? usable(items.get(meta)?.path);
    if (!path) { // EPUB 2의 guide는 표지 그림이나 표지 화면을 가리킨다.
      const href = all(opf, 'reference').find((r) => r.getAttribute('type') === 'cover')?.getAttribute('href');
      const to = resolve(rootPath, href)?.path;
      if (to) path = usable(to) ?? (zip.has(to) ? (await drawnIn(to)).first : null);
    }
    // 낱말 cover가 든 이름. discovery나 뒤표지는 아니다.
    path ??= [...items].map(([id, i]) => [`${id} ${i.path.split('/').pop()}`, i.path])
      .find(([name, at]) => /(^|[^a-z])(front|book)?cover(image|img|page|art)?(?![a-z])/i.test(name) && !/back|rear/i.test(name) && usable(at))?.[1];
    if (!path) {
      const first = await drawnIn(chapters[0].path);
      if (first.count === 1 && first.length < 100) path = first.first;
    }
    if (!path || zip.size(path) > MAX_IMAGE_BYTES / 4) return null;
    return new Blob([await zip.bytes(path)], { type: types.get(path) });
  }

  // 주석 번호가 가리키는 글(문단들). 주석으로 보이지 않으면 null이라 보통 링크처럼 옮겨 간다.
  async function note(n, anchor, marker, sure) {
    if (!anchor) return null;
    const body = await parse(n);
    const target = [...body.getElementsByTagName('*')].find((e) => e.getAttribute('id') === anchor || e.getAttribute('name') === anchor);
    if (!target) return null;
    let block = noteBlock(body, target);
    if (block.localName === 'dt') block = block.nextElementSibling ?? block;
    // 장이나 절의 번호를 가리키는 링크는 주석이 아니다.
    const heading = (e) => e && /^h[1-6]$/.test(tagOf(e));
    if (!sure && tagOf(block) !== 'aside' && (heading(block) || heading(block.firstElementChild))) return null;
    // 번호 있는 목록의 항목은 번호가 글에 없으므로, 띄어쓰기만 보고 앞 숫자를 지우지 않는다.
    const loose = !target.closest('ol');
    const first = (lines(block)[0] ?? '');
    // 번호가 글에 붙어 있어도(<a>1</a>홍길동) 앞에 번호만 따로 감싼 것이 있으면 주석이다.
    let looks = sure || tagOf(block) === 'aside'
      || (marker !== '' && (stripNumber(first, marker, loose) !== first || (lines(block, marker)[0] ?? '') !== first))
      || [...block.getElementsByTagName('a')].some((a) => RETURN.test(a.textContent));
    for (let e = target; !looks && e && e !== body; e = e.parentElement) {
      looks = ['epub:type', 'role', 'class', 'id'].some((a) => /note|(^|\s)fn|annot|주석|각주|미주/i.test(e.getAttribute(a) ?? ''));
    }
    if (!looks) return null;
    const read = (node) => {
      let [head, ...rest] = lines(node, marker);
      if (head === undefined) return [];
      // 번호만 감싼 것을 떼고 남은 마침표나 닫는 괄호(<a>1</a>. 글)
      if (head !== lines(node)[0]) head = head.replace(/^([\])]+[.:]?|[.:](?![.\d]))\s*/, '');
      return [stripNumber(head, marker, loose), ...rest].filter(Boolean);
    };
    let parts = read(block);
    // 번호만 있는 문단이면 글은 바로 뒤에 있다.
    for (let next = block.nextElementSibling, hop = 0; !parts.length && next && hop < 2; next = next.nextElementSibling, hop++) parts = read(next);
    // 아주 긴 것은 주석 하나가 아니라 장이나 목록 전체다.
    return parts.length && parts.join('').length <= 3000 ? parts : null;
  }

  const texts = new Map();
  return {
    cover,
    note,
    count: chapters.length,
    toc,
    title: all(opf, 'title')[0]?.textContent.replace(/\s+/g, ' ').trim() ?? '',
    creator: all(opf, 'creator')[0]?.textContent.replace(/\s+/g, ' ').trim() ?? '',
    // 검색 결과에 붙일 이름: 그 장이나 앞 장의 차례 제목.
    label: (n) => toc.filter((e) => e.chapter <= n).at(-1)?.title ?? `${n}장`,
    // 책 전체에서의 위치(0~100). f는 그 장 안에서의 비율.
    percent: (n, f) => Math.round((sizes.slice(0, n - 1).reduce((a, b) => a + b, 0) + sizes[n - 1] * f) / total * 100),
    // percent의 거꾸로: 그 위치의 장과 장 안에서의 비율.
    at(percent) {
      let rest = (percent / 100) * total, n = 1;
      while (n < chapters.length && rest >= sizes[n - 1]) rest -= sizes[n++ - 1];
      return { chapter: n, fraction: Math.min(1, rest / sizes[n - 1]) };
    },
    async render(n, urls) {
      const { nodes, images } = await build(n);
      // 같은 그림은 한 번만 풀고, 하나씩 차례로 처리한다.
      const made = new Map();
      let used = 0;
      for (const { img, path, type } of images) {
        try {
          if (!made.has(path)) {
            if (made.size >= MAX_IMAGES || (used += zip.size(path)) > MAX_IMAGE_BYTES) continue;
            const url = URL.createObjectURL(new Blob([await zip.bytes(path)], { type }));
            urls.push(url);
            made.set(path, url);
          }
          img.src = made.get(path);
          await img.decode();
          tone(img);
        } catch (e) { console.error(e); }
      }
      return nodes;
    },
    async text(n) {
      if (!texts.has(n)) texts.set(n, (await build(n, false)).nodes.map((node) => node.textContent).join(' '));
      return texts.get(n);
    },
  };
}
