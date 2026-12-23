// 세 화면이 함께 쓰는 코드: 서버 연결, 반 색, 순록 그림
const COLORS = ['', '#e23b3b', '#f08a1d', '#f2c61f', '#58b13c', '#12a38b', '#2f9be8', '#3f5bd8', '#8b4fd1', '#e556a5', '#8a5a3b'];
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const HEAT = ['예선 1조', '예선 2조', '결승전'];

function connect(hello, onMsg, onState) {
  let ws, wait = 500, last = 0;
  const open = () => {
    ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host);
    ws.onopen = () => { wait = 500; last = Date.now(); ws.send(JSON.stringify(hello())); onState(true); };
    ws.onmessage = e => { last = Date.now(); onMsg(JSON.parse(e.data)); };
    ws.onclose = () => { onState(false); setTimeout(open, wait + Math.random() * 700); wait = Math.min(4000, wait * 1.6); };
  };
  open();
  setInterval(() => {
    if (ws.readyState !== 1) return;
    if (Date.now() - last > 35000) ws.close(); else ws.send('{"t":"ping"}');
  }, 12000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && ws.readyState === 1) ws.send('{"t":"ping"}'); });
  return o => { if (ws.readyState !== 1) return false; ws.send(JSON.stringify(o)); return true; };
}

// 같은 점수·기록이면 같은 순위
const ranked = (rows, key) => rows.map(r => ({ ...r, rank: 1 + rows.filter(x => x[key] > r[key]).length }));

// 반 색 코와 목도리를 한 순록이 끄는 썰매
const deer = (c, label = c) => `<svg class="deer" viewBox="0 0 210 110" aria-hidden="true">
<g stroke-linecap="round" stroke-linejoin="round">
<path d="M66 72 118 62" stroke="#5b3a24" stroke-width="3" fill="none"/>
<path d="M6 92q-6-10 4-12M8 95h58q10 0 10-9" stroke="#5b3a24" stroke-width="5" fill="none"/>
<path d="M8 50q12 6 14 16h40q2-12 10-14-1 34-16 34H22Q8 84 8 50z" fill="${COLORS[c]}"/>
<text x="41" y="83" font-size="22" font-weight="800" text-anchor="middle" fill="#fff" stroke="#0005" stroke-width="3" paint-order="stroke">${label}</text>
<g class="l1" stroke="#7b4a2a" stroke-width="8"><path d="M116 74 108 99"/><path d="M151 74l9 24"/></g>
<g class="l2" stroke="#6a3f23" stroke-width="8"><path d="M121 74l7 25"/><path d="M147 74l-6 25"/></g>
<path d="M102 54q-9-6-7 5" stroke="#fff" stroke-width="6" fill="none"/>
<ellipse cx="131" cy="63" rx="30" ry="17" fill="#9a5f38"/>
<path d="M146 60 158 32l18 8-14 32z" fill="#9a5f38"/>
<path d="M147 50l19 9-4 9-19-9z" fill="${COLORS[c]}"/><path d="M148 60l-9 13 9 4 6-13z" fill="${COLORS[c]}"/>
<path d="M163 20 154 4M158 11l-10-2M172 19l4-17M174 11l9-5" stroke="#5b3a24" stroke-width="4.5" fill="none"/>
<path d="M157 28l-13-4q4 11 13 10z" fill="#7b4a2a"/>
<ellipse cx="174" cy="33" rx="20" ry="14" fill="#9a5f38"/><ellipse cx="186" cy="38" rx="10" ry="8" fill="#c99467"/>
<circle cx="175" cy="29" r="3" fill="#2a1a10"/><circle cx="195" cy="34" r="8" fill="${COLORS[c]}"/><circle cx="193" cy="31" r="2.4" fill="#fffc"/>
</g></svg>`;
