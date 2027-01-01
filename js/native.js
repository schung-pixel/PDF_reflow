// APK 안에서만 쓰는 연결. 브라우저에서는 window.Android가 없어 아무것도 하지 않는다.
export const android = window.Android ?? null;

// 다른 앱에서 누르거나 공유한 PDF를 하나씩 가져온다. add(blob, name, onStored, onFull, source)
// 넣다가 두 번 앱이 죽은 것은 버리고 skip(name)으로 알린다.
export function onIncoming(add, skip) {
  if (!android) return;
  let chain = Promise.resolve();
  const taken = new Set();
  window.pdfIncoming = () => {
    chain = chain.then(async () => {
      for (const { id, name, source } of JSON.parse(android.incoming())) {
        if (taken.has(id)) continue;
        taken.add(id);
        if (android.attempt?.(id) > 2) {
          android.done(id);
          skip?.(name);
          continue;
        }
        // 하나를 읽지 못해도 나머지는 가져온다.
        try {
          const res = await fetch(`incoming/${id}`);
          if (res.ok) await add(await res.blob(), name, () => android.done(id), () => android.untry?.(id), source);
        } catch (e) {
          console.error(e);
        }
      }
    }).catch(console.error);
    return chain;
  };
  return window.pdfIncoming();
}

// saved는 앱이 저장을 마쳤거나 받을 앱을 골랐을 때 부른다. 저장 창을 그냥 닫으면 부르지 않는다.
// 조각을 넘기는 중에 또 부르면 두 파일이 섞이므로 그때는 아무것도 하지 않고 false.
let handing = false;
export async function exportFile(file, share, saved) {
  if (handing) return false;
  handing = true;
  try {
    window.pdfSaved = saved ?? null;
    android.exportBegin(file.name);
    const step = 3 << 18; // 3의 배수라 조각마다 base64를 따로 풀 수 있다.
    for (let i = 0; i < file.size; i += step) {
      const bytes = new Uint8Array(await file.slice(i, i + step).arrayBuffer());
      let text = '';
      for (let j = 0; j < bytes.length; j += 0x8000) text += String.fromCharCode(...bytes.subarray(j, j + 0x8000));
      android.exportChunk(btoa(text));
    }
    android.exportEnd(share);
    return true;
  } finally {
    handing = false;
  }
}

if (android) {
  // 인터넷 권한은 드라이브 백업만 쓴다. WebRTC는 CSP와 웹뷰의 통신 차단을 지나가므로 화면에서 없앤다.
  delete window.RTCPeerConnection;
  delete window.webkitRTCPeerConnection;
  // 상태 표시줄 색을 테마에 맞춘다.
  const paint = () => {
    const [r, g, b] = getComputedStyle(document.body).backgroundColor.match(/\d+/g).map(Number);
    android.theme(r, g, b);
  };
  new MutationObserver(paint).observe(document.documentElement, { attributes: true });
  paint();
  // 본문에서 글을 고를 때는 앱의 팝업만 띄운다. 입력 칸과 다른 창에서는 휴대폰의 기본 메뉴를 둔다.
  document.addEventListener('pointerdown', (e) => android.ownMenu?.(!!e.target.closest?.('#content, #pick') && !e.target.closest('input, textarea')), true);
  // 뒤로 가기: 글을 고른 중이면 선택만 풀고, 열린 창을 먼저 닫고, 읽는 중이면 목록으로. 처리했으면 true.
  window.pdfBack = () => {
    const selection = window.getSelection();
    if (!selection.isCollapsed) {
      selection.removeAllRanges();
      return true;
    }
    const dialog = [...document.querySelectorAll('dialog[open]')].pop();
    if (dialog) {
      if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close();
      return true;
    }
    if (history.state) {
      history.back();
      return true;
    }
    return false;
  };
}
