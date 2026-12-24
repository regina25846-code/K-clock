// K-Clock 1.4.6-1 시험 (PND-0498 PND-0490)
// ① 본체가 답을 안 줘도 «항상 위 다시 걸기»·«밝기 알리기» 부탁이 끝없이 밀리지 않고, 풀리면 곧 0.5초 간격으로 돌아온다.
// ② «시작 시 실행»은 사용자가 고른 뜻을 따로 적어 두고 윈도우의 실제 상태와 맞춘다 — 등록이 지워졌으면 되살리고, 끈 것은 지킨다.
// ③ 핀을 끄면 창이 실제로 풀린다. 화면이 넘기는 인자 이름이 본체와 전부 맞는다.
// 실행: node tests/kclock_1461.test.cjs [dist 폴더]   (폴더를 주면 그 판으로 — 앞 판을 주면 ①②가 떨어져야 재현이다)
// 본체는 가짜(window.__TAURI__), 시간은 playwright 가짜 시계 — 소리·바깥 접속 없음.
const fs = require('fs');
const path = require('path');
const { chromium } = require(process.env.PLAYWRIGHT_PATH || '/Users/openclaw-mini/.openclaw/workspace/node_modules/playwright');
const DIST = path.resolve(process.argv[2] || path.join(__dirname, '..', 'dist'));
const URL0 = 'file://' + path.join(DIST, 'index.html');

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) pass++; else fail++;
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra !== undefined ? ' — ' + extra : ''));
}

// 본체 명령과 화면이 넘겨야 하는 인자 이름(그 판의 main.rs 에서 읽음). 타우리 2 는 on_top → onTop 처럼 카멜로 바꿔 찾는다.
const KEYS = {};
for (const m of fs.readFileSync(path.join(DIST, '..', 'src-tauri', 'src', 'main.rs'), 'utf8').matchAll(/#\[tauri::command\]\s*(?:async\s+)?fn (\w+)\(([^)]*)\)/g)) {
  KEYS[m[1]] = m[2].split(',').map((a) => a.trim()).filter((a) => a && !/:\s*tauri::/.test(a))
    .map((a) => a.split(':')[0].trim().replace(/_(\w)/g, (_, c) => c.toUpperCase()));
}

// 가짜 본체. 진짜처럼 인자 이름이 틀리면 오류로 답한다. FAKE.how(cmd, 순번) 이 'ok' | 'fail' | 'hold' | 'lose' | 숫자(ms 늦게) 를 정한다.
function fakeBackend(init) {
  const F = window.FAKE = { calls: [], n: {}, held: [], open: {}, os: { auto: init.auto || 'on', top: true }, mode: init.mode || {}, setWorks: true };
  F.how = (cmd) => { const m = F.mode[cmd] !== undefined ? F.mode[cmd] : F.mode['*']; return m === undefined ? 'ok' : m; };
  F.pending = (cmd) => F.open[cmd] || 0;
  F.count = (cmd) => F.n[cmd] || 0;
  F.release = () => { F.mode = {}; F.held.splice(0).forEach((f) => f()); };
  window.__TAURI__ = { core: { invoke(cmd, args) {
    F.n[cmd] = F.count(cmd) + 1; F.open[cmd] = F.pending(cmd) + 1;
    if (cmd !== 'refresh_always_on_top' && cmd !== 'sample_backdrop_luma') F.calls.push([cmd, args]);
    return new Promise((res, rej) => {
      const run = (bad) => {
        F.open[cmd]--;
        if (bad) return rej('fake failure');
        for (const k of init.keys[cmd] || []) if (!args || args[k] === undefined) return rej(`command ${cmd} missing required key ${k}`);
        // 켜기는 작업 관리자의 끈 표시까지 풀고, 끄기는 등록값만 지운다(자동 시작 플러그인과 같음)
        if (cmd === 'set_autostart') { if (F.setWorks) F.os.auto = args.enabled ? 'on' : F.os.auto === 'blocked' ? 'blocked' : 'none'; return res(null); }
        if (cmd === 'set_always_on_top') F.os.top = args.onTop;
        res(cmd === 'get_autostart_state' ? F.os.auto : cmd === 'get_autostart' ? F.os.auto === 'on' : cmd === 'sample_backdrop_luma' ? [30, 100, 100] : cmd === 'get_app_version' ? '1.4.6-1' : cmd === 'list_system_sounds' ? [] : null);
      };
      let h = F.how(cmd);
      if (h === 'lose1') { F.mode[cmd] = 'ok'; h = 'lose'; }
      if (h === 'lose') return;
      if (h === 'hold') return void F.held.push(() => run(false));
      if (h === 'fail') return void run(true);
      if (typeof h === 'number') return void setTimeout(() => run(false), h);
      run(false);
    });
  } } };
}

(async () => {
  const br = await chromium.launch({ args: ['--mute-audio'] });
  const P = 'refresh_always_on_top';

  async function open(init) {
    const cx = await br.newContext();
    const pg = await cx.newPage();
    const errs = []; pg.on('pageerror', (e) => errs.push(String(e && e.message || e)));
    await pg.clock.install({ time: new Date('2026-12-24T10:00:00') });
    await pg.addInitScript(fakeBackend, { keys: KEYS, ...init });
    await pg.goto(URL0);
    await pg.clock.runFor(3000);
    return { cx, pg, errs };
  }
  const cnt = (pg, c) => pg.evaluate((x) => FAKE.count(x), c);
  const pend = (pg, c) => pg.evaluate((x) => FAKE.pending(x), c);
  const setMode = (pg, m) => pg.evaluate((x) => { FAKE.mode = x; }, m);
  async function perTenSec(pg) { const a = await cnt(pg, P); await pg.clock.runFor(10000); return await cnt(pg, P) - a; }

  // ── ① 밀린 부탁 ──
  { // 보통 때: 0.5초마다 그대로
    const { cx, pg } = await open();
    const n = await perTenSec(pg);
    ok(n >= 19 && n <= 21, '보통 때 10초에 20번(0.5초 간격 그대로)', n);

    // 답을 안 줌 5분(앞 판이면 600개). 더 긴 시간은 바로 아래 «30일»이 본다 — 가짜 시계로 몇 시간은 너무 오래 걸린다
    await setMode(pg, { '*': 'hold' });
    await pg.clock.runFor(300000);
    const p5 = await pend(pg, P);
    ok(p5 <= 16, '답 없음 5분: 밀린 수 16 이하', p5);
    // 풀림: 한꺼번에 답이 오면 곧 원래 간격
    await pg.evaluate(() => FAKE.release());
    const c0 = await cnt(pg, P);
    await pg.clock.runFor(1000);
    ok(await cnt(pg, P) > c0, '풀린 뒤 1초 안에 항상 위를 다시 부탁', await cnt(pg, P) - c0);
    const back = await perTenSec(pg);
    ok(back >= 19 && back <= 21 && await pend(pg, P) === 0, '풀린 뒤 10초에 20번으로 돌아오고 밀린 수 0', back);
    await cx.close();
  }
  { // 아주 오래: 상한에 닿은 뒤엔 하나도 안 는다
    const { cx, pg } = await open();
    await setMode(pg, { '*': 'hold' });
    const r = await pg.evaluate(() => {
      // 화면의 문지기를 시간만 크게 넘기며 직접 두드린다(가짜 시계로 며칠은 너무 오래 걸림)
      if (typeof makeGate !== 'function') return null;
      const real = performance.now; let t = performance.now(); performance.now = () => t;
      const g = makeGate('refresh_always_on_top'); let day3 = 0, sent = 0;
      for (let i = 0; i < 30 * 24 * 60; i++) { t += 60000; if (g.send()) sent++; if (i === 3 * 24 * 60) day3 = sent; }
      performance.now = real; return { day3, day30: sent };
    });
    ok(r && r.day30 <= 16 && r.day3 === r.day30, '사흘 막힘 = 30일 막힘(상한에서 멈춤, 16 이하)', JSON.stringify(r));
    await cx.close();
  }
  { // 늦게 줌
    const { cx, pg } = await open();
    await setMode(pg, { [P]: 3000 });
    let mx = 0; for (let i = 0; i < 12; i++) { await pg.clock.runFor(10000); mx = Math.max(mx, await pend(pg, P)); }
    ok(mx <= 3, '답이 3초씩 늦음 2분: 밀린 수 3 이하', mx);
    await setMode(pg, {}); await pg.clock.runFor(5000);
    const n = await perTenSec(pg); ok(n >= 19 && n <= 21, '늦음이 끝나면 10초에 20번', n);
    await cx.close();
  }
  { // 실패로 줌
    const { cx, pg, errs } = await open();
    await setMode(pg, { [P]: 'fail' });
    const n = await perTenSec(pg);
    ok(n >= 19 && n <= 21 && await pend(pg, P) === 0, '실패로 답해도 0.5초 간격·밀린 수 0', n);
    ok(!errs.some((e) => e.includes('fake failure')), '실패 답이 처리 안 된 오류로 새지 않음', errs.length);
    await cx.close();
  }
  { // 한 번만 유실
    const { cx, pg } = await open();
    await setMode(pg, { [P]: 'lose1' });
    await pg.clock.runFor(1000);
    const c0 = await cnt(pg, P); await pg.clock.runFor(4000);
    ok(await cnt(pg, P) > c0, '답 하나가 영영 안 와도 몇 초 안에 다시 부탁', await cnt(pg, P) - c0);
    const n = await perTenSec(pg); ok(n >= 19 && n <= 21, '그 뒤 10초에 20번', n);
    await cx.close();
  }
  { // 항상 위 답만 계속 사라지고 다른 부탁엔 답함(본체는 살아 있음)
    const { cx, pg } = await open();
    await setMode(pg, { [P]: 'lose' });
    await pg.clock.runFor(300000);
    const p = await pend(pg, P);
    ok(p <= 40, '항상 위 답만 5분 사라짐: 밀린 수 40 이하', p);
    await cx.close();
  }
  { // 5분 막힌 동안의 답이 풀린 뒤에도 전부 사라짐 → 그래도 다시 살아난다
    const { cx, pg } = await open();
    await setMode(pg, { '*': 'lose' });
    await pg.clock.runFor(300000);
    await setMode(pg, {});
    await pg.evaluate(() => openPanel('settings'));
    await pg.clock.runFor(5000);
    const n = await perTenSec(pg); ok(n >= 19 && n <= 21, '본체가 다른 부탁에 답하면 몇 초 안에 0.5초로', n);
    await cx.close();
  }
  { // 핀 껐다 켬
    const { cx, pg } = await open();
    await pg.evaluate(() => toggleAlwaysOnTop());
    let n = await perTenSec(pg); ok(n === 0, '항상 위 끔: 다시 걸기 0번', n);
    await pg.evaluate(() => toggleAlwaysOnTop());
    n = await perTenSec(pg); ok(n >= 19 && n <= 21, '다시 켬: 10초에 20번', n);
    // 막힌 동안 껐다 → 풀려도 다시 걸지 않는다
    await setMode(pg, { '*': 'hold' });
    await pg.clock.runFor(60000);
    await pg.evaluate(() => toggleAlwaysOnTop());
    await pg.evaluate(() => FAKE.release());
    n = await perTenSec(pg); ok(n === 0, '막힌 동안 끄면 풀린 뒤에도 0번', n);
    // 막힌 동안 스무 번 껐다 켜도 상한 그대로
    await pg.evaluate(() => toggleAlwaysOnTop());
    await setMode(pg, { '*': 'hold' });
    for (let i = 0; i < 40; i++) { await pg.evaluate(() => toggleAlwaysOnTop()); await pg.clock.runFor(1000); }
    const p = await pend(pg, P); ok(p <= 16, '막힌 채 껐다 켜기 20번: 다시 걸기 밀린 수 16 이하', p);
    await cx.close();
  }
  { // 밝기 막대 끌기(set_brightness)도 같은 문지기
    const { cx, pg } = await open();
    const drag = () => pg.evaluate(() => { for (let v = 0; v <= 255; v++) changeBrightness(v); });
    await pg.evaluate(() => setClockAuto(false));
    await setMode(pg, { '*': 'hold' });
    await drag();
    const p = await pend(pg, 'set_brightness');
    ok(p <= 16, '막힌 채 밝기 막대 256칸 끌기: 밀린 수 16 이하', p);
    await pg.evaluate(() => FAKE.release());
    await pg.clock.runFor(3000);
    const last = await pg.evaluate(() => FAKE.calls.filter((c) => c[0] === 'set_brightness').pop()[1].value);
    ok(last === 255, '풀리면 마지막 밝기 값이 본체에 전해짐', last);
    await cx.close();
  }

  // ── ② 시작 시 실행 ── (저장소가 남는 같은 사용자로 껐다 켠다)
  // auto = 윈도우 상태: 'on' 켜짐 / 'blocked' 작업 관리자에서 끔 / 'none' 등록 없음
  const WISH = 'kclock.autostart.v1';
  async function user(auto, seed) {
    const cx = await br.newContext();
    if (seed) await cx.addInitScript((s) => { if (!localStorage.getItem('__seeded')) { for (const k in s) localStorage.setItem(k, s[k]); localStorage.setItem('__seeded', '1'); } }, seed);
    // 윈도우 등록값(os)은 화면 저장소가 아니라 여기서 들고 다음 시작에 넘긴다 → 새 사람 판정에 안 섞인다
    const u = { cx, os: auto };
    u.start = async (mode, setWorks) => {
      const pg = await cx.newPage();
      await pg.addInitScript(fakeBackend, { keys: KEYS, auto: u.os, mode });
      if (setWorks === false) await pg.addInitScript(() => { FAKE.setWorks = false; });
      await pg.goto(URL0); await pg.waitForTimeout(500);
      u.read = async () => { u.os = await pg.evaluate(() => FAKE.os.auto); return { os: u.os, ...await pg.evaluate((k) => ({ sw: !document.getElementById('tog-auto').classList.contains('off'), wish: localStorage.getItem(k), sets: FAKE.count('set_autostart') }), WISH) }; };
      u.pg = pg; return u.read();
    };
    u.quit = async () => { await u.read(); await u.pg.close(); };
    u.click = async () => { await u.pg.evaluate(() => toggleAutostart()); await u.pg.waitForTimeout(100); return u.read(); };
    return u;
  }
  const S = (r) => `윈도우 ${r.os}·스위치 ${r.sw ? '켜짐' : '꺼짐'}·뜻 ${r.wish}·등록 부탁 ${r.sets}번`;
  const is = (r, os, wish) => r.os === os && r.sw === (os === 'on') && r.wish === wish;
  { // 한 사람이 쭉 쓰는 흐름
    const u = await user('none');
    let r = await u.start(); ok(is(r, 'on', 'on') && r.sets === 1, '새로 설치: 처음 한 번 켜 줌', S(r));
    r = await u.click(); ok(is(r, 'none', 'off'), '스위치로 끔', S(r));
    await u.quit(); r = await u.start(); ok(is(r, 'none', 'off'), '껐다 켜도 꺼진 채', S(r));
    await u.quit(); r = await u.start(); ok(is(r, 'none', 'off'), '한 번 더 켜도 꺼진 채', S(r));
    r = await u.click(); ok(is(r, 'on', 'on'), '다시 켬', S(r));
    await u.quit(); r = await u.start(); ok(is(r, 'on', 'on') && r.sets === 0, '켠 것도 그대로', S(r));
    // 설치 파일로 덮어 깔기 = 등록값만 지워짐
    await u.quit(); u.os = 'none'; r = await u.start(); ok(is(r, 'on', 'on'), '덮어 깐 뒤(등록 지워짐): 켜 둔 사람은 되살아남', S(r));
    // 작업 관리자에서 끔 → 설정 창을 열면 실제 상태로, 다시 켜도 꺼진 채
    await u.pg.evaluate(() => { FAKE.os.auto = 'blocked'; openPanel('settings'); }); await u.pg.waitForTimeout(100);
    r = await u.read(); ok(r.os === 'blocked' && !r.sw, '작업 관리자에서 끈 뒤 설정을 열면 스위치도 꺼짐', S(r));
    await u.quit(); r = await u.start(); ok(r.os === 'blocked' && !r.sw && r.sets === 0, '작업 관리자에서 끈 것도 지킴', S(r));
    r = await u.click(); ok(is(r, 'on', 'on'), '그 뒤 앱 스위치로 켜면 켜짐', S(r));
    r = await u.click(); await u.quit(); u.os = 'none'; r = await u.start(); ok(is(r, 'none', 'off') && r.sets === 0, '끈 사람은 덮어 깔아도 꺼진 채', S(r));
    await u.cx.close();
  }
  // 뜻 × 윈도우 상태 전부. [끝 상태, 끝 뜻, 등록 부탁 횟수] — 두 번째 시작에도 같아야 한다
  const same = (w) => ({ on: ['on', w, 0], blocked: ['blocked', w, 0] });
  const TABLE = {
    '없음(예전 판에서 옴)': [null, { on: ['on', 'on', 0], blocked: ['blocked', 'off', 0], none: ['on', 'on', 1] }],
    '켬': ['on', { ...same('on'), none: ['on', 'on', 1] }],
    // 끔 × on = 작업 관리자에서 다시 켠 것 → 뜻도 켬으로 바뀐다(PND-0500, 1.4.6 까지는 끔으로 남아 다시 깔면 꺼졌다)
    '끔': ['off', { ...same('off'), on: ['on', 'on', 0], none: ['none', 'off', 0] }],
  };
  for (const [name, [wish, row]] of Object.entries(TABLE)) {
    const seed = { alarms: '[]', ...(wish ? { [WISH]: wish } : {}) };
    for (const [os, [os2, wish2, sets]] of Object.entries(row)) {
      const u = await user(os, seed);
      let r = await u.start(); ok(is(r, os2, wish2) && r.sets === sets, `뜻 ${name} × 윈도우 ${os}`, S(r));
      await u.quit(); r = await u.start(); ok(is(r, os2, wish2) && r.sets === 0, `  └ 두 번째 시작`, S(r));
      await u.cx.close();
    }
    for (const [how, label] of [['fail', '읽기 실패'], ['lose', '답이 안 옴']]) for (const os of ['on', 'none']) {
      const u = await user(os, seed);
      const r = await u.start({ get_autostart_state: how, get_autostart: how });
      ok(r.os === os && r.wish === wish && r.sets === 0, `뜻 ${name} × 윈도우 ${os} × ${label}: 아무것도 안 바꿈`, S(r));
      await u.cx.close();
    }
  }
  { // 처음 켤 때 본체가 답을 못 하면, 다음에 켤 때 «처음 한 번»을 마저 한다
    const u = await user('none');
    await u.start({ get_autostart_state: 'lose', get_autostart: 'lose' }); await u.quit();
    let r = await u.start({ set_autostart: 'lose' }); ok(r.os === 'none' && r.wish === null, '켜 달라는 부탁에 답이 없으면 뜻을 안 적음', S(r)); await u.quit();
    r = await u.start(); ok(is(r, 'on', 'on'), '새 설치 첫 시작이 막혔으면 다음 시작에 한 번 켜 줌', S(r)); await u.cx.close();
  }
  { // 등록이 안 먹히면 스위치도 꺼진 채(실제 상태)
    const u = await user('none');
    const r = await u.start(undefined, false); ok(r.os === 'none' && !r.sw && r.wish === null, '등록 실패: 스위치가 켜진 척하지 않음', S(r)); await u.cx.close();
  }
  { // 켜질 때 읽는 중(1.5초)에 사용자가 켰다 끔 → 늦게 온 답이 되살리지 않는다
    const u = await user('none', { [WISH]: 'on' });
    await u.start({ get_autostart_state: 1500 });
    await u.pg.evaluate(() => { toggleAutostart(); toggleAutostart(); }); await u.pg.waitForTimeout(3500);
    const r = await u.read(); ok(is(r, 'none', 'off'), '시작할 때 읽는 사이 사용자가 끄면 그 뜻이 이김', S(r)); await u.cx.close();
  }
  { // 빠르게 여러 번
    const u = await user('on', { alarms: '[]' });
    await u.start({ get_autostart_state: 30, set_autostart: 20 });
    await u.pg.evaluate(() => { toggleAutostart(); toggleAutostart(); toggleAutostart(); }); await u.pg.waitForTimeout(400);
    const r = await u.read(); ok(is(r, 'none', 'off'), '빠르게 세 번 누름: 스위치 = 실제(꺼짐)', S(r)); await u.cx.close();
  }

  // ── ③ 핀(항상 위) ──
  {
    const { cx, pg } = await open();
    const st = () => pg.evaluate(() => ({ top: FAKE.os.top, sw: !document.getElementById('tog-pin').classList.contains('off') }));
    const click = async () => { await pg.evaluate(() => toggleAlwaysOnTop()); await pg.clock.runFor(1500); return st(); };
    const T = (r) => `창 ${r.top ? '항상 위' : '풀림'}·스위치 ${r.sw ? '켜짐' : '꺼짐'}`;
    let r = await click(); ok(!r.top && !r.sw, '핀 끔: 창이 실제로 풀림', T(r));
    r = await click(); ok(r.top && r.sw, '핀 켬: 다시 항상 위', T(r));
    r = await click(); ok(!r.top && !r.sw, '핀 다시 끔', T(r));
    await click();
    // 본체가 답을 못 하는 동안 끔 → 풀리면 풀림
    await setMode(pg, { '*': 'hold' }); await pg.clock.runFor(10000); await click();
    await pg.evaluate(() => FAKE.release()); await pg.clock.runFor(3000);
    r = await st(); ok(!r.top && !r.sw, '막힌 동안 핀을 끄면 풀린 뒤 창도 풀림', T(r));
    await pg.reload(); await pg.clock.runFor(3000);
    r = await st(); console.log(`참고 핀을 끈 채 껐다 켠 뒤: 스위치 ${r.sw ? '켜짐' : '꺼짐'} (창은 늘 항상 위로 만들어진다. 1.4.6 까지는 핀 상태를 저장하지 않아 켜짐, 그 뒤는 꺼짐 — kclock_147.test.cjs)`);
    await cx.close();
  }
  { // 화면의 모든 본체 호출 × 본체 인자 이름
    const names = (s) => (s || '').split(',').map((a) => a.split(':')[0].trim()).filter(Boolean).sort().join(',');
    for (const f of ['index.html', 'about.html']) {
      const src = fs.readFileSync(path.join(DIST, f), 'utf8');
      const calls = [...src.matchAll(/invoke\(\s*'(\w+)'\s*(?:,\s*\{([^}]*)\})?/g)].map((m) => [m[1], m[2], m.index]);
      for (const g of src.matchAll(/(\w+)=makeGate\('(\w+)'/g)) for (const m of src.matchAll(new RegExp(g[1] + '\\.send\\((?:\\{([^}]*)\\})?\\)', 'g'))) calls.push([g[2], m[1], m.index]);
      ok(calls.length > 0, `${f}: 본체 호출 자리`, calls.length);
      for (const [cmd, args, at] of calls) {
        const want = KEYS[cmd] && [...KEYS[cmd]].sort().join(','), line = src.slice(0, at).split('\n').length;
        ok(want === names(args), `이름 ${f}:${line} ${cmd}`, `화면 «${names(args)}» / 본체 «${want}»`);
      }
    }
  }

  await br.close();
  console.log(`\n${DIST}\n결과: ${pass} 통과 / ${fail} 실패`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('ERR', e); process.exit(2); });
