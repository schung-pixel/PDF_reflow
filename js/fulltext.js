// 서재의 본문 검색에 쓰는 글. 문서마다 한 번 뽑아 기기 안(data의 'text-<id>')에 두고 거기서 찾는다.
import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';
import * as store from './store.js';
import * as ocr from './ocr/index.js';
import { openBook } from './epub/read.js';
import { readable } from './marks.js';
import { named } from './symbols.js';

let options = {};
export const init = (pdfOptions) => { options = pdfOptions; };

// PDF는 쪽마다, EPUB은 장마다의 글(pages). EPUB은 그 장의 차례 제목(labels)도 둔다. 스캔한 쪽은 인식해 둔 것만 쓴다(여기서 인식을 시작하지 않는다).
async function fromPdf(blob) {
  // 기호 글꼴을 가리려면 글꼴 이름이 있어야 한다(fontExtraProperties).
  const task = pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), ...options, fontExtraProperties: true });
  try {
    const pdf = await task.promise;
    const pages = [];
    let empty = 0;
    for (let num = 1; num <= pdf.numPages; num++) {
      const page = await pdf.getPage(num);
      let { items } = await page.getTextContent();
      if (items.reduce((n, i) => n + i.str.trim().length, 0) < 40) {
        const read = await ocr.cached(pdf, num);
        if (read) items = ocr.asTextContent(read, page, pdfjs.Util).items;
        else empty++;
      }
      ({ items } = await named(page, { items }));
      pages.push(readable(items.map((i) => i.str + (i.hasEOL ? ' ' : '')).join('')));
      page.cleanup();
    }
    // 대부분 글이 없는 스캔본은 저장해 두지 않는다. 나중에 인식하면 그 글을 찾아야 한다.
    return { pages, keep: empty * 2 < pdf.numPages };
  } finally {
    await task.destroy();
  }
}

async function fromEpub(blob) {
  const book = await openBook(blob);
  const pages = [], labels = [];
  for (let n = 1; n <= book.count; n++) {
    pages.push(await book.text(n));
    // 한 파일에 제목이 여럿이면 그 파일의 첫 제목을 쓴다.
    labels.push(book.toc.find((t) => t.chapter === n)?.title ?? book.label(n));
  }
  return { pages, labels, keep: true };
}

const known = new Map(); // id → 약속
export const forget = (id) => {
  known.delete(id);
  return store.dropText(id);
};
export function textOf(id) {
  if (!known.has(id)) {
    const job = (async () => {
      const saved = await store.text(id);
      if (saved) return saved;
      const blob = await store.data(id);
      // 내용으로 가린다. EPUB은 ZIP이라 'PK'로 시작한다.
      const epub = new Uint8Array(await blob.slice(0, 2).arrayBuffer()).join() === '80,75';
      const { keep, ...found } = await (epub ? fromEpub : fromPdf)(blob);
      if (keep) await store.saveText(id, found);
      else known.delete(id);
      return found;
    })();
    job.catch(() => known.delete(id));
    known.set(id, job);
  }
  return known.get(id);
}
