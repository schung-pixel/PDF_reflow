// 읽는 동안 화면이 꺼지지 않게 한다. 10분 동안 손대지 않으면 다시 꺼지도록 둔다.
import { android } from './native.js';

const IDLE = 10 * 60 * 1000;
let wanted = false, lock = null, asking = false, timer = 0, reading = () => false;

async function apply() {
  if (android) return android.keepAwake?.(wanted);
  if (!wanted) return void lock?.release().catch(console.error);
  if (lock || asking || document.hidden || !navigator.wakeLock) return;
  asking = true;
  try {
    lock = await navigator.wakeLock.request('screen');
    lock.addEventListener('release', () => { lock = null; });
    if (!wanted) await lock.release();
  } catch (e) {
    console.warn(e); // 절전 모드에서는 거절될 수 있다.
  }
  asking = false;
}

function set(next) {
  const changed = next !== wanted;
  wanted = next;
  // 브라우저는 화면을 벗어나면 잠금을 스스로 푼다. 돌아오면 다시 잡는다.
  if (changed || (next && !android && !lock)) apply();
}

export function poke() {
  clearTimeout(timer);
  if (!reading() || document.hidden) return set(false);
  set(true);
  timer = setTimeout(() => set(false), IDLE);
}

export function initAwake(isReading) {
  reading = isReading;
  for (const type of ['pointerdown', 'keydown', 'scroll']) window.addEventListener(type, poke, { passive: true });
  document.addEventListener('visibilitychange', poke);
}
