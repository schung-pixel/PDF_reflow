// EPUB 읽기. 책 안의 HTML은 믿지 않는다: 스크립트와 꾸밈은 버리고, 허용한 요소만 새로 만든다.
import { tone } from '../tone.js';
import { reader as unzip } from './zip.js';
import { rules, classes, declarations } from './style.js';

const KEEP = new Set(('p h1 h2 h3 h4 h5 h6 div span a em strong b i u s sup sub br hr ul ol li dl dt dd blockquote pre code kbd table thead tbody tfoot tr td th ' +
  'caption figure figcaption img ruby rt rp section article aside nav mark small big cite q abbr dfn var time').split(' '));
const DROP = new Set('script style link meta title head iframe frame object embed applet form input button select textarea template noscript audio video source canvas base'.split(' '));
const WRAPPERS = new Set('div section article main body'.split(' '));
const BLOCKS = new Set('p h1 h2 h3 h4 h5 h6 div section article aside nav ul ol dl blockquote pre table figure hr'.split(' '));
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

  // 그 장의 꾸밈. 연 책의 것만 문서에 둔다.
  const sheet = new CSSStyleSheet();
  document.adoptedStyleSheets = [sheet];
  const styled = new Set();
  async function style(n, doc) {
    if (styled.has(n)) return;
    styled.add(n);
    const base = chapters[n - 1].path;
    let css = '';
    for (const node of doc.querySelectorAll('link, style')) {
      if (node.localName === 'style') css += `${node.textContent}\n`;
      else if (/stylesheet/i.test(node.getAttribute('rel') ?? '')) {
        const to = resolve(base, node.getAttribute('href'));
        if (to && zip.has(to.path) && zip.size(to.path) <= MAX_CSS) css += `${await zip.text(to.path)}\n`;
      }
    }
    for (const rule of rules(css.slice(0, MAX_CSS), `#content.book-style section[data-page="${n}"]`)) {
      try { sheet.insertRule(rule, sheet.cssRules.length); } catch (e) { console.error(e); }
    }
  }
  // 책이 붙인 class와 style 속성. 앱의 이름과 겹치지 않게 앞에 c-를 붙인다.
  function dress(source, node) {
    const names = source.getAttribute('class');
    if (names) node.classList.add(...classes(names).split(' ').filter(Boolean));
    const inline = source.getAttribute('style');
    if (!inline) return;
    const holder = new CSSStyleSheet();
    holder.replaceSync(`x { ${inline} }`);
    for (const [name, v] of declarations(holder.cssRules[0]?.style ?? [])) node.style.setProperty(name, v);
  }

  async function parse(n) {
    const text = await textOf(chapters[n - 1].path) ?? '';
    let doc = new DOMParser().parseFromString(text, 'application/xhtml+xml');
    // XML로 읽히지 않는 책은 HTML로 읽는다.
    if (doc.getElementsByTagName('parsererror').length) doc = new DOMParser().parseFromString(text, 'text/html');
    return { doc, body: all(doc, 'body')[0] ?? doc.documentElement };
  }

  // 원본 노드를 안전한 새 노드로 옮긴다. 속성은 필요한 것만 다시 적는다.
  function copy(source, into, context, depth) {
    if (context.count++ > MAX_NODES || depth > 60) return;
    if (source.nodeType === 3 || source.nodeType === 4) return void into.append(source.data);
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
    if (name === 'img') {
      const img = picture(into, context, resolve(base, source.getAttribute('src')), source.getAttribute('alt') ?? '');
      if (img && context.styled) dress(source, img);
      return;
    }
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
      if (context.styled) dress(source, node);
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
    for (const child of source.childNodes) copy(child, node, context, depth + 1);
  }

  function picture(into, context, to, alt) {
    const type = to && (types.get(to.path) || IMAGES[to.path.split('.').pop().toLowerCase()]);
    if (!to || !zip.has(to.path) || !Object.values(IMAGES).includes(type)) return;
    const img = document.createElement('img');
    img.alt = alt;
    into.append(img);
    context.images.push({ img, path: to.path, type });
    return img;
  }

  // 감싸기만 하는 상자는 벗겨, 읽던 위치를 문단 단위로 잡을 수 있게 한다.
  function flatten(node, out) {
    for (const child of [...node.childNodes]) {
      const tag = child.nodeType === 1 ? child.localName : '';
      if (WRAPPERS.has(tag) && [...child.children].some((c) => BLOCKS.has(c.localName))) {
        if (child.dataset.anchor) {
          const mark = document.createElement('div');
          mark.dataset.anchor = child.dataset.anchor;
          out.push(mark);
        }
        flatten(child, out);
      } else if (BLOCKS.has(tag)) out.push(child);
      else if (child.nodeType === 1 || child.textContent.trim()) {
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

  async function build(n, keepStyle = false) {
    const context = { base: chapters[n - 1].path, count: 0, images: [], styled: keepStyle };
    const holder = document.createElement('div');
    const { doc, body } = await parse(n);
    if (keepStyle) await style(n, doc);
    for (const child of body.childNodes) copy(child, holder, context, 0);
    const nodes = flatten(holder, []);
    if (context.count > MAX_NODES) {
      const note = document.createElement('p');
      note.className = 'note';
      note.textContent = '이 장은 너무 길어 뒷부분을 생략했습니다.';
      nodes.push(note);
    }
    nodes.forEach((node, i) => { node.dataset.at = i / nodes.length; });
    return { nodes, images: context.images };
  }

  const texts = new Map();
  return {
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
    async render(n, urls, keepStyle) {
      const { nodes, images } = await build(n, keepStyle);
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
      if (!texts.has(n)) texts.set(n, (await build(n)).nodes.map((node) => node.textContent).join(' '));
      return texts.get(n);
    },
  };
}
