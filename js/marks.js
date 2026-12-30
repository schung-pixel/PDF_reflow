// 화면에서 글자의 위치를 찾는 공통 도구.

import { unmark } from './split.js';
import { symbols } from './symbols.js';

// root 안의 글자를 빈칸 없이 이어 붙이고, 각 글자가 어느 노드의 몇째인지 기억한다.
// marks면 숨은 하이픈 따위도 글자로 센다(예전에 저장한 번호를 읽을 때만).
export function letters(root, skip, marks = false) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, skip ? { acceptNode: (n) => (n.parentElement.closest(skip) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) } : null);
  let text = '';
  const at = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const s = node.data;
    // 숨은 하이픈과 줄바꿈 표시는 양쪽 정렬이 넣었든 책에 있든 글자로 세지 않는다. 그래야 저장한 번호가 보기 설정을 따라 밀리지 않는다.
    const split = node.parentElement.closest('[data-split]');
    for (let i = 0; i < s.length; i++) {
      if (/\s/.test(readable(s[i])) || (!unmark(s[i]) && (!marks || split))) continue;
      text += s[i].toLowerCase()[0];
      at.push([node, i]);
    }
  }
  return { text, at };
}

// 빈칸 글자를 제어 문자(U+0001 따위)로 적은 PDF가 있어, 그것도 빈칸으로 본다. 길이는 바꾸지 않는다.
export const readable = (s) => symbols(s.replace(/[\u0000-\u001f]/g, ' '));
export const readableContent = (content) => ({ ...content, items: content.items.map((i) => (i.str ? { ...i, str: readable(i.str) } : i)) });
export const compact = (s) => readable(unmark(s)).replace(/\s+/g, '').toLowerCase();

// 찾는 말이 root 안에서 차지하는 범위들. 줄바꿈이나 빈칸이 달라도 찾는다.
export function ranges(root, query) {
  const want = compact(query);
  const { text, at } = letters(root);
  const found = [];
  for (let i = want ? text.indexOf(want) : -1; i >= 0; i = text.indexOf(want, i + want.length)) {
    const range = document.createRange();
    range.setStart(...at[i]);
    const [node, offset] = at[i + want.length - 1];
    range.setEnd(node, offset + 1);
    found.push(range);
  }
  return found;
}

// 선택 범위를 글자 노드별 사각형으로 나눈다.
export function textRects(range) {
  const out = [];
  const root = range.commonAncestorContainer;
  const nodes = root.nodeType === 3 ? [root] : [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (range.intersectsNode(n)) nodes.push(n);
  for (const node of nodes) {
    const part = document.createRange();
    part.setStart(node, node === range.startContainer ? range.startOffset : 0);
    part.setEnd(node, node === range.endContainer ? range.endOffset : node.length);
    if (!part.toString().trim()) continue;
    for (const rect of part.getClientRects()) if (rect.width > 0.5) out.push({ node, rect });
  }
  return out;
}

// 같은 줄의 사각형은 하나로 합친다.
export function mergeLines(rects) {
  const lines = [];
  for (const r of rects.slice().sort((a, b) => a.top - b.top || a.left - b.left)) {
    const line = lines.find((l) => Math.min(l.bottom, r.bottom) - Math.max(l.top, r.top) > Math.min(l.bottom - l.top, r.height) / 2);
    if (!line) lines.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
    else {
      line.left = Math.min(line.left, r.left);
      line.right = Math.max(line.right, r.right);
      line.top = Math.min(line.top, r.top);
      line.bottom = Math.max(line.bottom, r.bottom);
    }
  }
  return lines;
}
