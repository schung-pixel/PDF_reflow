// EPUB은 ZIP이다. 읽기와 쓰기를 브라우저의 압축 기능만으로 한다.
const table = Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
const crc32 = (bytes) => {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = table[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const encoder = new TextEncoder();

// 만들기. add(name, 내용, 압축 여부)를 차례로 부르고 끝에 blob()을 부른다.
export function writer() {
  const parts = [], central = [];
  let offset = 0;
  const record = (size, fill) => {
    const view = new DataView(new ArrayBuffer(size));
    fill((at, v) => view.setUint16(at, v, true), (at, v) => view.setUint32(at, v, true));
    return new Uint8Array(view.buffer);
  };
  return {
    async add(name, content, compress = true) {
      const data = content instanceof Blob ? new Uint8Array(await content.arrayBuffer())
        : typeof content === 'string' ? encoder.encode(content) : content;
      const packed = compress
        ? new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer())
        : data;
      const file = encoder.encode(name), crc = crc32(data), method = compress ? 8 : 0;
      const head = record(30, (u16, u32) => {
        u32(0, 0x04034b50); u16(4, 20); u16(6, 0x800); u16(8, method); u16(12, 0x21);
        u32(14, crc); u32(18, packed.length); u32(22, data.length); u16(26, file.length);
      });
      central.push(record(46, (u16, u32) => {
        u32(0, 0x02014b50); u16(4, 20); u16(6, 20); u16(8, 0x800); u16(10, method); u16(14, 0x21);
        u32(16, crc); u32(20, packed.length); u32(24, data.length); u16(28, file.length); u32(42, offset);
      }), file);
      parts.push(head, file, new Blob([packed]));
      offset += head.length + file.length + packed.length;
    },
    blob(type) {
      const size = central.reduce((n, c) => n + c.length, 0);
      const end = record(22, (u16, u32) => {
        u32(0, 0x06054b50); u16(8, central.length / 2); u16(10, central.length / 2); u32(12, size); u32(16, offset);
      });
      return new Blob([...parts, ...central, end], { type });
    },
  };
}

// 읽기. 필요한 항목만 그때 푼다. 지나치게 큰 항목은 메모리를 지키려고 거절한다.
const LIMIT = 64 * 1024 * 1024;

export async function reader(blob) {
  const slice = async (from, to) => new DataView(await blob.slice(from, to).arrayBuffer());
  const tailAt = Math.max(0, blob.size - 65557);
  const tail = await slice(tailAt, blob.size);
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('EPUB 파일이 손상되었습니다.');
  const count = tail.getUint16(end + 10, true), size = tail.getUint32(end + 12, true), start = tail.getUint32(end + 16, true);
  const dir = await slice(start, start + size);
  const decoder = new TextDecoder();
  const entries = new Map();
  for (let at = 0, i = 0; i < count && at + 46 <= dir.byteLength; i++) {
    const nameLength = dir.getUint16(at + 28, true);
    const name = decoder.decode(new Uint8Array(dir.buffer, at + 46, nameLength));
    entries.set(name, { method: dir.getUint16(at + 10, true), packed: dir.getUint32(at + 20, true), size: dir.getUint32(at + 24, true), at: dir.getUint32(at + 42, true) });
    at += 46 + nameLength + dir.getUint16(at + 30, true) + dir.getUint16(at + 32, true);
  }

  async function bytes(name) {
    const e = entries.get(name);
    if (!e) return null;
    if (e.size > LIMIT) throw new Error('EPUB 안의 파일이 너무 큽니다.');
    const head = await slice(e.at, e.at + 30);
    const from = e.at + 30 + head.getUint16(26, true) + head.getUint16(28, true);
    const packed = blob.slice(from, from + e.packed);
    if (e.method === 0) return new Uint8Array(await packed.arrayBuffer());
    if (e.method !== 8) throw new Error('지원하지 않는 압축 방식입니다.');
    // 머리에 적힌 크기를 믿지 않고 풀면서 센다.
    const stream = packed.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const chunks = [];
    for (let total = 0; ;) {
      const { done, value } = await stream.read();
      if (done) break;
      if ((total += value.length) > LIMIT) { await stream.cancel(); throw new Error('EPUB 안의 파일이 너무 큽니다.'); }
      chunks.push(value);
    }
    return new Uint8Array(await new Blob(chunks).arrayBuffer());
  }

  return {
    has: (name) => entries.has(name),
    size: (name) => entries.get(name)?.size ?? 0,
    bytes,
    async text(name) {
      const data = await bytes(name);
      if (!data) return null;
      const utf16 = (data[0] === 0xff && data[1] === 0xfe) ? 'utf-16le' : (data[0] === 0xfe && data[1] === 0xff) ? 'utf-16be' : 'utf-8';
      return new TextDecoder(utf16).decode(data);
    },
  };
}
