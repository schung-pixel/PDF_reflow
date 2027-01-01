// 변환기 안에서 잡히지 않은 오류도 화면 쪽에 알린다.
self.addEventListener('unhandledrejection', (e) => self.postMessage({ type: 'crash', error: String(e.reason?.message ?? e.reason) }));
importScripts('browser.worker.global.js');
