// 크리스마스 단체 게임 서버 (설치할 패키지 없음, Node.js 18 이상)
// 실행: node server.js  →  /  학생,  /screen  큰 화면,  /host  진행자
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const makeQR = require('./qr.js');
const QUESTIONS = require('./questions.js');

const PORT = process.env.PORT || 3000;
const SAVE = path.join(__dirname, 'save.json');
const CLASSES = 10;
const RACE_LIMIT = 60;        // 레이싱 제한 시간(초)
const MAX_TAPS = 20;          // 1초에 인정하는 최대 연타 수 (자동 클릭 방지)
const FINALISTS = 2;          // 조별 결승 진출 반 수
let hostPin = process.env.HOST_PIN || '';

// ───────── 게임 상태 ─────────
const fresh = () => ({
  phase: 'lobby', groups: [[1, 2, 3, 4, 5], [6, 7, 8, 9, 10]],
  results: [null, null, null], goal: 150, heat: 0,
  rounds: [], questions: QUESTIONS.map((q, i) => ({ id: i + 1, ...q })), voteSec: 15, q: null, double: false,
  sizes: Array(CLASSES).fill(27), pickSize: 15, pick: null, drawn: {},   // 반 인원, 뽑을 인원, 뽑힌 번호, 번호별 뽑힌 횟수
});
let G = fresh();
const players = new Map();    // token → {token,c,n,bot,ws,taps,vote,...}
const socks = new Set();
let race = null, voteEnd = 0, timer = null, dirty = false;

try {
  const s = JSON.parse(fs.readFileSync(SAVE, 'utf8'));
  if (Date.now() - s.at < 6 * 3600e3) {
    G = { ...fresh(), ...s.G }; hostPin = hostPin || s.pin;
    for (const p of s.players) players.set(p.token, { ...p, taps: 0, vote: null });
    if (/^race(Count|Run)$/.test(G.phase)) G.phase = 'raceIntro';
    if (G.phase === 'voteOpen') G.phase = 'voteBoard';
  }
} catch {}
setInterval(() => {
  if (!dirty) return; dirty = false;
  const ps = [...players.values()].filter(p => !p.bot).map(({ token, c, n }) => ({ token, c, n }));
  fs.writeFile(SAVE, JSON.stringify({ at: Date.now(), pin: hostPin, G, players: ps }), () => {});
}, 4000).unref();

const active = p => !G.pick || G.pick[p.c - 1].includes(p.n);   // 추첨 중이면 뽑힌 번호만
const online = p => (p.bot || !!p.ws) && active(p);
const counts = () => {
  const a = Array(CLASSES + 1).fill(0);
  for (const p of players.values()) if (online(p)) a[p.c]++;
  return a;
};
const joined = () => { const a = Array.from({ length: CLASSES }, () => []); for (const p of players.values()) if (online(p)) a[p.c - 1].push(p.n); return a; };
// 덜 뽑힌 번호부터, 같은 횟수끼리는 무작위로
function choose(c, k, skip = []) {
  const pool = Array.from({ length: G.sizes[c - 1] }, (_, i) => i + 1).filter(n => !skip.includes(n));
  for (let i = pool.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [pool[i], pool[j]] = [pool[j], pool[i]]; }
  const got = pool.sort((a, b) => (G.drawn[`${c}-${a}`] || 0) - (G.drawn[`${c}-${b}`] || 0)).slice(0, k);
  for (const n of got) G.drawn[`${c}-${n}`] = (G.drawn[`${c}-${n}`] || 0) + 1;
  return got;
}
const heatClasses = h => h < 2 ? G.groups[h]
  : [0, 1].flatMap(i => (G.results[i]?.rank || []).filter(r => r.n > 0).slice(0, FINALISTS).map(r => r.c));
const scores = () => {
  const s = Array(CLASSES + 1).fill(0);
  for (const r of G.rounds) if (r.pts) for (let c = 1; c <= CLASSES; c++) s[c] += r.pts[c];
  return s;
};

// ───────── 레이싱 ─────────
function raceRows() {
  return race.classes.map(c => {
    const r = race.by[c];
    return { c, n: r.n, taps: r.taps, p: r.fin ? 1 : r.max, fin: r.fin ? (r.fin - race.start) / 1000 : 0 };
  }).sort((a, b) => (a.fin || 1e9) - (b.fin || 1e9) || b.p - a.p || b.n - a.n || a.c - b.c);
}
function startRace() {
  const classes = heatClasses(G.heat);
  race = { classes, by: {}, start: Date.now() + 4000, token: {} };
  for (const c of classes) race.by[c] = { n: 0, taps: 0, max: 0, fin: 0 };
  for (const p of players.values()) {
    p.taps = 0; p.in = classes.includes(p.c) && active(p); p.counted = false; p.last = race.start; p.bank = 4;
    if (p.in && online(p)) { p.counted = true; race.by[p.c].n++; }
    if (p.bot) p.speed = 5 + Math.random() * 3.5;
  }
  G.phase = 'raceCount'; push();
  clearTimeout(timer);
  timer = setTimeout(() => {
    G.phase = 'raceRun'; push();
    timer = setTimeout(endRace, RACE_LIMIT * 1000);
  }, 4000);
}
function tap(p, k) {
  if (G.phase !== 'raceRun' || !p.in || !race) return;
  const now = Date.now(), r = race.by[p.c];
  p.bank = Math.min(MAX_TAPS * 2, p.bank + (now - p.last) / 1000 * MAX_TAPS); p.last = now;
  k = Math.min(Math.max(0, k | 0), Math.floor(p.bank)); p.bank -= k;
  if (!k) return;
  if (!p.counted) { p.counted = true; r.n++; }
  p.taps += k;
  if (r.fin) return;
  r.taps += k;
  r.max = Math.max(r.max, Math.min(1, r.taps / (r.n * G.goal)));
  if (r.max >= 1) {
    r.fin = now;
    if (race.classes.every(c => race.by[c].fin || !race.by[c].n)) endRace();
  }
}
function endRace() {
  if (G.phase !== 'raceRun') return;
  clearTimeout(timer);
  const mvp = [...players.values()].filter(p => p.in && p.taps).sort((a, b) => b.taps - a.taps).slice(0, 3)
    .map(p => ({ c: p.c, n: p.n, taps: p.taps }));
  G.results[G.heat] = { rank: raceRows(), mvp };
  if (G.heat < 2) G.results[2] = null;       // 예선을 다시 하면 결승 기록은 지움
  G.phase = 'raceDone'; push();
}

// ───────── 소수결 ─────────
function openVote(q, dbl) {
  for (const p of players.values()) {
    p.vote = null;
    if (p.bot) { p.pick = Math.random() < (q.bias ??= 0.3 + Math.random() * 0.4) ? 0 : 1; p.when = Date.now() + 1000 + Math.random() * (G.voteSec - 3) * 1000; }
  }
  G.q = { id: q.id, cat: q.cat, q: q.q, a: q.a, b: q.b }; delete q.bias;
  G.double = !!dbl; G.phase = 'voteOpen';
  voteEnd = Date.now() + G.voteSec * 1000; push();
  clearTimeout(timer); timer = setTimeout(closeVote, G.voteSec * 1000 + 400);
}
function closeVote() {
  if (G.phase !== 'voteOpen') return;
  clearTimeout(timer);
  const n = [0, 0], by = [Array(CLASSES + 1).fill(0), Array(CLASSES + 1).fill(0)];
  for (const p of players.values()) if (p.vote === 0 || p.vote === 1) { n[p.vote]++; by[p.vote][p.c]++; }
  const win = n[0] === n[1] || !n[0] || !n[1] ? -1 : n[0] < n[1] ? 0 : 1;   // 동점·만장일치는 무효
  const pts = win < 0 ? null : by[win].map(x => x * (G.double ? 2 : 1));
  G.rounds.push({ ...G.q, n, win, pts, double: G.double });
  G.phase = 'voteResult'; push();
}

// ───────── 상태 전송 ─────────
function pub() {
  const s = { t: 's', phase: G.phase, counts: counts(), goal: G.goal, heat: G.heat };
  if (G.phase === 'draw') { s.pick = G.pick; s.on = joined(); }
  if (G.phase.startsWith('race')) {
    s.groups = G.groups; s.results = G.results; s.classes = heatClasses(G.heat);
    if (G.phase === 'raceCount') s.left = race.start - Date.now();
    if (G.phase === 'raceRun') { s.left = race.start + RACE_LIMIT * 1000 - Date.now(); s.rows = raceRows(); }
  }
  if (G.phase.startsWith('vote')) {
    s.no = G.rounds.length + (G.phase === 'voteOpen' ? 1 : 0); s.scores = scores(); s.double = G.double;
    if (G.phase === 'voteOpen') { s.q = G.q; s.left = voteEnd - Date.now(); s.sec = G.voteSec; s.voted = votedCount(); }
    if (G.phase === 'voteResult') s.round = G.rounds.at(-1);
  }
  return s;
}
const votedCount = () => { let v = 0; for (const p of players.values()) if (p.vote !== null && online(p)) v++; return v; };
const me = p => p && { c: p.c, n: p.n, taps: p.taps || 0, vote: p.vote ?? null, in: !!p.in, out: !active(p) };
function hostExtra() {
  return { pick: G.pick, pickSize: G.pickSize, sizes: G.sizes, groups: G.groups, results: G.results, questions: G.questions, voteSec: G.voteSec, scores: scores(),
    finalists: heatClasses(2), ready: !!(G.results[0] && G.results[1]),
    rounds: G.rounds.map(r => ({ id: r.id, q: r.q, n: r.n, win: r.win, double: r.double })),
    bots: [...players.values()].filter(p => p.bot).length };
}
function sendTo(ws, s) {
  if (ws.role === 'play') ws.json({ ...s, me: me(ws.p) });
  else if (ws.role === 'host' && ws.ok) ws.json({ ...s, host: hostExtra() });
  else if (ws.role === 'screen') ws.json(s);
}
function push() { dirty = true; const s = pub(); for (const ws of socks) sendTo(ws, s); }

let tick = 0, countsDirty = false;
setInterval(() => {
  tick++;
  const now = Date.now();
  if (G.phase === 'raceRun') {
    for (const p of players.values()) if (p.bot && p.in) { p.acc = (p.acc || 0) + p.speed * 0.2 * (0.6 + Math.random() * 0.8); const k = Math.floor(p.acc); p.acc -= k; tap(p, k); }
  }
  if (G.phase === 'raceRun') {
    const rows = raceRows(), big = JSON.stringify({ t: 'r', rows, left: race.start + RACE_LIMIT * 1000 - now });
    for (const ws of socks) if (ws.role === 'screen' || (ws.role === 'host' && ws.ok)) ws.text(big);
    if (tick % 4 === 0) for (const ws of socks) if (ws.role === 'play' && ws.p?.in) ws.text(big);
  }
  if (G.phase === 'voteOpen') {
    for (const p of players.values()) if (p.bot && active(p) && p.vote === null && now > p.when) p.vote = p.pick;
    if (tick % 3 === 0) { const m = JSON.stringify({ t: 'v', voted: votedCount() }); for (const ws of socks) if (ws.role === 'screen' || (ws.role === 'host' && ws.ok)) ws.text(m); }
  }
  if (countsDirty && tick % 3 === 0) {
    countsDirty = false;
    const m = JSON.stringify({ t: 'c', counts: counts(), on: G.phase === 'draw' ? joined() : undefined });
    for (const ws of socks) if (ws.role === 'screen' || (ws.role === 'host' && ws.ok)) ws.text(m);
  }
}, 200);
setInterval(() => { for (const ws of socks) { if (Date.now() - ws.seen > 45000) ws.kill(); } }, 10000);

// ───────── 메시지 처리 ─────────
let pinFails = 0;
function onMessage(ws, m) {
  if (m.t === 'ping') return ws.json({ t: 'pong' });
  if (m.t === 'hello') {
    if (ws.role) return;
    if (m.role === 'screen') { ws.role = 'screen'; return sendTo(ws, pub()); }
    if (m.role === 'host') { ws.role = 'host'; return ws.json({ t: 'pin', make: !hostPin }); }
    ws.role = 'play';
    const p = players.get(String(m.token || ''));
    if (p && !p.bot) attach(ws, p);
    return sendTo(ws, pub());
  }
  if (ws.role === 'play') {
    if (m.t === 'join') {
      const c = m.c | 0, n = m.n | 0;
      if (c < 1 || c > CLASSES || n < 1 || n > 50) return ws.json({ t: 'err', msg: '반과 번호를 다시 확인해 주세요.' });
      if (!active({ c, n })) return ws.json({ t: 'err', msg: `${c}반 ${n}번은 이번에 뽑히지 않았어요. 큰 화면을 보며 응원해 주세요!` });
      let old = [...players.values()].find(p => !p.bot && p.c === c && p.n === n);
      if (old && old !== ws.p) {
        if (old.ws) return ws.json({ t: 'err', msg: `${c}반 ${n}번은 이미 접속 중이에요. 내 번호가 맞다면 진행자에게 알려 주세요.` });
        players.delete(old.token);          // 폰을 바꿨거나 저장이 지워진 경우: 이어받기
      }
      if (ws.p) { if (ws.p !== old && /^race(Count|Run)$|^voteOpen$/.test(G.phase)) return ws.json({ t: 'err', msg: '게임이 끝난 뒤에 바꿀 수 있어요.' }); players.delete(ws.p.token); }
      const p = { ...(old || { taps: 0, vote: null, last: Date.now(), bank: 4 }), c, n, token: crypto.randomBytes(12).toString('hex'), ws: null };
      players.set(p.token, p); attach(ws, p); dirty = true;
      ws.json({ t: 'joined', token: p.token });
      return sendTo(ws, pub());
    }
    if (!ws.p) return;
    if (m.t === 'tap') tap(ws.p, m.k);
    if (m.t === 'vote' && G.phase === 'voteOpen' && active(ws.p) && (m.v === 0 || m.v === 1)) { ws.p.vote = m.v; ws.json({ t: 'voteok', v: m.v }); }
    return;
  }
  if (ws.role === 'host') {
    if (m.t === 'pin') {
      const pin = String(m.pin || '');
      if (!hostPin) { if (pin.length < 4) return ws.json({ t: 'err', msg: '4자리 이상으로 만들어 주세요.' }); hostPin = pin; dirty = true; }
      const good = pin === hostPin;
      const wait = good && pinFails < 20 ? 0 : Math.min(3000, 300 * ++pinFails);
      return setTimeout(() => { if (good) { pinFails = 0; ws.ok = true; ws.json({ t: 'pinok' }); sendTo(ws, pub()); } else ws.json({ t: 'err', msg: '비밀번호가 달라요.' }); }, wait);
    }
    if (ws.ok && m.t === 'cmd') command(ws, m);
  }
}
function attach(ws, p) {
  if (p.ws && p.ws !== ws) { p.ws.p = null; p.ws.json({ t: 'bye' }); p.ws.end(); }
  ws.p = p; p.ws = ws; countsDirty = true;
}
function command(ws, m) {
  const busy = /^race(Count|Run)$|^voteOpen$/.test(G.phase);
  const no = msg => ws.json({ t: 'err', msg });
  if (busy && !['stop', 'kick'].includes(m.a)) return no('진행 중인 게임을 먼저 끝내 주세요.');
  switch (m.a) {
    case 'lobby': G.phase = 'lobby'; break;
    case 'raceIntro': {
      const h = m.heat | 0;
      if (h < 0 || h > 2) return;
      if (h === 2 && !(G.results[0] && G.results[1])) return no('예선 두 경기를 먼저 마쳐 주세요.');
      G.heat = h; G.phase = 'raceIntro'; break;
    }
    case 'raceStart':
      if (G.phase !== 'raceIntro') return no('경기 소개 화면을 먼저 띄워 주세요.');
      if (!heatClasses(G.heat).some(c => counts()[c])) return no('이 조에 접속한 학생이 없어요.');
      return startRace();
    case 'draw':
      G.pickSize = Math.min(50, Math.max(1, m.v | 0)) || 15;
      if (Array.isArray(m.sizes) && m.sizes.length === CLASSES) G.sizes = m.sizes.map(x => Math.min(50, Math.max(1, x | 0)));
      G.pick = G.sizes.map((_, i) => choose(i + 1, G.pickSize).sort((a, b) => a - b)); G.phase = 'draw'; break;
    case 'drawShow': if (!G.pick) return no('먼저 참가자를 뽑아 주세요.'); G.phase = 'draw'; break;
    case 'drawOff': G.pick = null; G.drawn = {}; if (G.phase === 'draw') G.phase = 'lobby'; break;
    case 'swap': {
      const c = m.c | 0, n = m.n | 0, list = G.pick?.[c - 1];
      if (!list?.includes(n)) return no('이번에 뽑힌 번호가 아니에요.');
      const [x] = choose(c, 1, list);
      if (!x) return no('바꿀 수 있는 번호가 남아 있지 않아요.');
      G.pick[c - 1] = list.map(y => y === n ? x : y).sort((a, b) => a - b); G.phase = 'draw';
      ws.json({ t: 'note', msg: `${c}반 ${n}번 대신 ${x}번을 뽑았어요.` }); break;
    }
    case 'bracket': G.phase = 'raceBracket'; break;
    case 'shuffle': {
      if (G.results.some(Boolean)) return no('이미 치른 경기가 있어요. 조를 다시 짜려면 레이싱 기록을 지워 주세요.');
      const a = Array.from({ length: CLASSES }, (_, i) => i + 1);
      for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
      G.groups = [a.slice(0, 5), a.slice(5)].map(g => g.sort((x, y) => x - y)); G.phase = 'raceBracket'; break;
    }
    case 'raceClear': G.results = [null, null, null]; G.groups = fresh().groups; G.phase = 'raceBracket'; break;
    case 'goal': G.goal = [100, 150, 200].includes(m.v) ? m.v : 150; break;
    case 'stop': if (G.phase === 'raceRun') return endRace(); if (G.phase === 'voteOpen') return closeVote(); return;
    case 'voteIntro': G.phase = 'voteIntro'; break;
    case 'voteSec': G.voteSec = [10, 15, 20, 30].includes(m.v) ? m.v : 15; break;
    case 'voteStart': { const q = G.questions.find(q => q.id === m.id); if (!q) return; return openVote(q, m.double); }
    case 'addQ': {
      const f = (s, n) => String(s || '').trim().slice(0, n), q = f(m.q, 60), a = f(m.x, 24), b = f(m.y, 24);
      if (!q || !a || !b) return no('질문과 두 선택지를 모두 적어 주세요.');
      G.questions.unshift({ id: Math.max(0, ...G.questions.map(x => x.id)) + 1, cat: '직접 추가', q, a, b }); break;
    }
    case 'voteBoard': case 'voteFinal': G.phase = m.a; break;
    case 'voteUndo': G.rounds.pop(); G.phase = 'voteBoard'; break;
    case 'voteClear': G.rounds = []; G.phase = 'voteIntro'; break;
    case 'bots':
      for (const p of [...players.values()]) if (p.bot) players.delete(p.token);
      if (m.on) for (let c = 1; c <= CLASSES; c++) for (let n = 1; n <= G.sizes[c - 1]; n++) { const token = `bot-${c}-${n}`; players.set(token, { token, c, n, bot: true, taps: 0, vote: null }); }
      break;
    case 'kick': {
      const p = [...players.values()].find(p => !p.bot && p.c === (m.c | 0) && p.n === (m.n | 0));
      if (!p) return no('그 번호로 접속한 학생이 없어요.');
      players.delete(p.token); if (p.ws) { p.ws.p = null; p.ws.json({ t: 'bye' }); p.ws.end(); }
      ws.json({ t: 'note', msg: `${p.c}반 ${p.n}번을 비웠어요.` }); break;
    }
    case 'reset':
      G = fresh(); race = null;
      for (const p of [...players.values()]) { players.delete(p.token); if (p.ws) { p.ws.p = null; p.ws.json({ t: 'bye' }); p.ws.end(); } }
      break;
    default: return;
  }
  push();
}

// ───────── 웹 서버 ─────────
const PAGES = { '/': 'play.html', '/screen': 'screen.html', '/host': 'host.html', '/common.js': 'common.js' };
const lanIP = () => Object.values(os.networkInterfaces()).flat().find(i => i && i.family === 'IPv4' && !i.internal)?.address;
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), p = u.pathname.replace(/(.)\/$/, '$1');
  if (p === '/addr' || p === '/qr.svg') {
    let host = req.headers.host || '';
    if (/^(localhost|127\.)/.test(host) && lanIP()) host = `${lanIP()}:${PORT}`;
    const url = `${String(req.headers['x-forwarded-proto'] || 'http').split(',')[0]}://${host}`;
    res.writeHead(200, { 'content-type': p === '/addr' ? 'text/plain; charset=utf-8' : 'image/svg+xml', 'cache-control': 'no-store' });
    return res.end(p === '/addr' ? url : makeQR(url + '/'));
  }
  const f = PAGES[p];
  if (!f) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); return res.end('없는 주소예요.'); }
  fs.readFile(path.join(__dirname, f), (e, d) => {
    res.writeHead(e ? 500 : 200, { 'content-type': (f.endsWith('.js') ? 'text/javascript' : 'text/html') + '; charset=utf-8', 'cache-control': 'no-cache' });
    res.end(e ? '파일이 빠졌어요: ' + f : d);
  });
});

// 작은 WebSocket 구현 (텍스트 메시지만 사용)
server.on('upgrade', (req, sock) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) return sock.destroy();
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' +
    crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64') + '\r\n\r\n');
  sock.setNoDelay(true);
  let buf = Buffer.alloc(0), gone = false;
  const frame = (op, data) => {
    if (gone || !sock.writable) return;
    const n = data.length;
    const h = n < 126 ? Buffer.from([0x80 | op, n]) : n < 65536 ? Buffer.from([0x80 | op, 126, n >> 8, n & 255]) : null;
    if (!h) return;
    if (sock.writableLength > 1e6) return ws.kill();   // 너무 느린 기기는 끊고 다시 접속시킴
    sock.write(Buffer.concat([h, data]));
  };
  const ws = {
    role: '', p: null, ok: false, seen: Date.now(),
    text: s => frame(1, Buffer.from(s)), json: o => frame(1, Buffer.from(JSON.stringify(o))),
    end: () => { frame(8, Buffer.from([3, 232])); sock.end(); }, kill: () => sock.destroy(),
  };
  const close = () => {
    if (gone) return; gone = true; socks.delete(ws);
    if (ws.p && ws.p.ws === ws) { ws.p.ws = null; countsDirty = true; }
  };
  socks.add(ws);
  sock.on('close', close); sock.on('error', () => sock.destroy()); sock.on('end', () => sock.end());
  sock.on('data', d => {
    ws.seen = Date.now();
    buf = buf.length ? Buffer.concat([buf, d]) : d;
    while (buf.length >= 2) {
      const op = buf[0] & 15, fin = buf[0] & 128, masked = buf[1] & 128; let n = buf[1] & 127, o = 2;
      if (n === 126) { if (buf.length < 4) return; n = buf.readUInt16BE(2); o = 4; }
      if (n === 127 || n > 4096 || !masked || !fin) return ws.kill();
      if (buf.length < o + 4 + n) return;
      const mask = buf.subarray(o, o + 4), data = Buffer.from(buf.subarray(o + 4, o + 4 + n));
      for (let i = 0; i < n; i++) data[i] ^= mask[i & 3];
      buf = buf.subarray(o + 4 + n);
      if (op === 8) { ws.end(); return; }
      if (op === 9) { frame(10, data); continue; }
      if (op !== 1) continue;
      let m; try { m = JSON.parse(data.toString()); } catch { continue; }
      if (m && typeof m === 'object') try { onMessage(ws, m); } catch (e) { console.error(e); }
    }
  });
});
server.listen(PORT, () => {
  const ip = lanIP();
  console.log(`\n크리스마스 게임 서버가 켜졌어요.\n  학생    http://${ip || 'localhost'}:${PORT}\n  큰 화면  http://localhost:${PORT}/screen\n  진행자  http://localhost:${PORT}/host\n`);
});
