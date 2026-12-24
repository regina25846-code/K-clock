// K-Clock 1.4.6-1 시험 (PND-0498 PND-0490)
// ① 본체가 답을 안 줘도 «항상 위 다시 걸기»·«밝기 알리기» 부탁이 끝없이 밀리지 않고, 풀리면 곧 0.5초 간격으로 돌아온다.
// ② «시작 시 실행»은 새로 설치한 사람만 처음 한 번 켜 주고, 그 뒤엔 사용자가 끈 것을 지킨다. 스위치는 실제 상태 그대로.
// 실행: node tests/kclock_1461.test.cjs [dist 폴더]   (폴더를 주면 그 판으로 — 앞 판을 주면 ①②가 떨어져야 재현이다)
// 본체는 가짜(window.__TAURI__), 시간은 playwright 가짜 시계 — 소리·바깥 접속 없음.
const path = require('path');
const { chromium } = require(process.env.PLAYWRIGHT_PATH || '/Users/openclaw-mini/.openclaw/workspace/node_modules/playwright');
const DIST = path.resolve(process.argv[2] || path.join(__dirname, '..', 'dist'));
const URL0 = 'file://' + path.join(DIST, 'index.html');

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) pass++; else fail++;
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra !== undefined ? ' — ' + extra : ''));
}

// 가짜 본체. FAKE.how(cmd, 순번) 이 'ok' | 'fail' | 'hold' | 'lose' | 숫자(ms 늦게) 를 정한다.
function fakeBackend(init) {
  const F = window.FAKE = { calls: [], n: {}, held: [], open: {}, os: { auto: init.auto }, mode: init.mode || {}, setWorks: true };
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
        if (cmd === 'set_autostart') { if (F.setWorks) F.os.auto = args.enabled; return res(null); }
        res(cmd === 'get_autostart' ? F.os.auto : cmd === 'sample_backdrop_luma' ? [30, 100, 100] : cmd === 'get_app_version' ? '1.4.6-1' : cmd === 'list_system_sounds' ? [] : null);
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
    await pg.addInitScript(fakeBackend, init || { auto: true });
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
  async function user(auto, seed) {
    const cx = await br.newContext();
    if (seed) await cx.addInitScript((s) => { if (!localStorage.getItem('__seeded')) { for (const k in s) localStorage.setItem(k, s[k]); localStorage.setItem('__seeded', '1'); } }, seed);
    // 윈도우 등록값(os)은 화면 저장소가 아니라 여기서 들고 다음 시작에 넘긴다 → 새 사람 판정에 안 섞인다
    const u = { cx, os: auto };
    u.start = async (mode, setWorks) => {
      const pg = await cx.newPage();
      await pg.addInitScript(fakeBackend, { auto: u.os, mode });
      if (setWorks === false) await pg.addInitScript(() => { FAKE.setWorks = false; });
      await pg.goto(URL0); await pg.waitForTimeout(500);
      u.read = async () => { u.os = await pg.evaluate(() => FAKE.os.auto); return { os: u.os, sw: await pg.evaluate(() => !document.getElementById('tog-auto').classList.contains('off')) }; };
      u.pg = pg; return u.read();
    };
    u.quit = async () => { await u.read(); await u.pg.close(); };
    u.click = async () => { await u.pg.evaluate(() => toggleAutostart()); await u.pg.waitForTimeout(100); return u.read(); };
    return u;
  }
  const S = (r) => `윈도우 ${r.os ? '켜짐' : '꺼짐'}·스위치 ${r.sw ? '켜짐' : '꺼짐'}`;
  {
    const u = await user(false);
    let r = await u.start(); ok(r.os && r.sw, '새로 설치: 처음 한 번 켜 줌', S(r));
    r = await u.click(); ok(!r.os && !r.sw, '스위치로 끔', S(r));
    await u.quit(); r = await u.start(); ok(!r.os && !r.sw, '껐다 켜도 꺼진 채', S(r));
    await u.quit(); r = await u.start(); ok(!r.os && !r.sw, '한 번 더 켜도 꺼진 채', S(r));
    r = await u.click(); ok(r.os && r.sw, '다시 켬', S(r));
    await u.quit(); r = await u.start(); ok(r.os && r.sw, '켠 것도 그대로', S(r));
    // 작업 관리자에서 끔 → 설정 창을 열면 실제 상태로, 다시 켜도 꺼진 채
    await u.pg.evaluate(() => { FAKE.os.auto = false; openPanel('settings'); }); await u.pg.waitForTimeout(100);
    r = await u.read(); ok(!r.os && !r.sw, '윈도우에서 끈 뒤 설정을 열면 스위치도 꺼짐', S(r));
    await u.quit(); r = await u.start(); ok(!r.os && !r.sw, '윈도우에서 끈 것도 지킴', S(r));
    await u.cx.close();
  }
  for (const [name, seed] of [['알람만 저장한 사람', { alarms: '[]' }], ['1.4.5 를 켜 보기만 한 사람', { panelColor: 'auto', clockAutoColor: '1', 'kclock.autoDefaults.v1': '1' }]]) {
    let u = await user(false, seed);
    let r = await u.start(); ok(!r.os && !r.sw, `쓰던 사람(${name}) 꺼져 있음 → 지킴`, S(r));
    await u.quit(); r = await u.start(); ok(!r.os && !r.sw, `쓰던 사람(${name}) 두 번째도`, S(r)); await u.cx.close();
    u = await user(true, seed);
    r = await u.start(); ok(r.os && r.sw, `쓰던 사람(${name}) 켜져 있음 → 그대로`, S(r)); await u.cx.close();
  }
  { // 처음 켤 때 본체가 답을 못 하면, 다음에 켤 때 «처음 한 번»을 마저 한다
    const u = await user(false);
    await u.start({ get_autostart: 'lose' }); await u.quit();
    const r = await u.start(); ok(r.os && r.sw, '새 설치 첫 시작이 막혔으면 다음 시작에 한 번 켜 줌', S(r)); await u.cx.close();
  }
  { // 등록이 안 먹히면 스위치도 꺼진 채(실제 상태)
    const u = await user(false);
    const r = await u.start(undefined, false); ok(!r.os && !r.sw, '등록 실패: 스위치가 켜진 척하지 않음', S(r)); await u.cx.close();
  }
  { // 빠르게 여러 번
    const u = await user(true, { alarms: '[]' });
    await u.start({ get_autostart: 30, set_autostart: 20 });
    await u.pg.evaluate(() => { toggleAutostart(); toggleAutostart(); toggleAutostart(); }); await u.pg.waitForTimeout(400);
    const r = await u.read(); ok(!r.os && !r.sw, '빠르게 세 번 누름: 스위치 = 실제(꺼짐)', S(r)); await u.cx.close();
  }

  await br.close();
  console.log(`\n${DIST}\n결과: ${pass} 통과 / ${fail} 실패`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('ERR', e); process.exit(2); });
