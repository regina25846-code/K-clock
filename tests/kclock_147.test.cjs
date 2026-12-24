// K-Clock 다음 판 시험 (PND-0500)
// ㉠ «항상 위» 끈 것을 껐다 켜도 기억한다(처음 쓰는 사람은 켜짐 그대로).
// ㉡ «시작 시 실행»을 끄고 곧바로 PC 가 꺼져 화면 저장소가 날아가도 끈 뜻이 남는다(본체가 누르는 즉시 파일에 적는다).
// ㉢ 작업 관리자에서 끈 걸 다시 켠 사람은, 제거하고 다시 깔아도 켜진 채.
// 실행: node tests/kclock_147.test.cjs [dist 폴더]   (앞 판 dist 를 주면 떨어져야 재현이다)
// 본체는 가짜(window.__TAURI__) — 소리·바깥 접속 없음. 본체 쪽 파일 쓰기는 autostart_state.rs 의 rustc 시험이 본다.
const path = require('path');
const { chromium } = require(process.env.PLAYWRIGHT_PATH || '/Users/openclaw-mini/.openclaw/workspace/node_modules/playwright');
const DIST = path.resolve(process.argv[2] || path.join(__dirname, '..', 'dist'));
const URL0 = 'file://' + path.join(DIST, 'index.html');
const WISH = 'kclock.autostart.v1';

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) pass++; else fail++;
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra !== undefined ? ' — ' + extra : ''));
}

// 가짜 본체: os = 윈도우 등록 상태, file = 본체가 적어 둔 뜻(없으면 null), top = 창이 항상 위인가(창은 늘 항상 위로 만들어진다)
function fakeBackend(init) {
  const F = window.FAKE = { os: init.os, file: init.file, top: true, calls: [], mode: init.mode || {} };
  window.__TAURI__ = { core: { invoke(cmd, args) {
    F.calls.push([cmd, args]);
    if (F.mode[cmd] === 'lose') return new Promise(() => {});
    if (F.mode[cmd] === 'fail') return Promise.reject('fake failure');
    let r = null;
    if (cmd === 'set_autostart') F.os = args.enabled ? 'on' : F.os === 'blocked' ? 'blocked' : 'none';
    if (cmd === 'set_autostart_wish') F.file = args.on ? 'on' : 'off';
    if (cmd === 'get_autostart_wish') r = F.file;
    if (cmd === 'get_autostart_state') r = F.os;
    if (cmd === 'set_always_on_top') F.top = args.onTop;
    if (cmd === 'refresh_always_on_top' && F.top) F.top = true;
    if (cmd === 'sample_backdrop_luma') r = [30, 100, 100];
    if (cmd === 'get_app_version') r = '1.4.6';
    if (cmd === 'list_system_sounds') r = [];
    return Promise.resolve(r);
  } } };
}

(async () => {
  const br = await chromium.launch({ args: ['--mute-audio'] });

  // 한 사람: 화면 저장소(ls)·윈도우 등록(os)·본체 파일(file)을 들고 껐다 켠다
  async function user(init) {
    const u = { os: 'none', file: null, ls: {}, ...init };
    u.start = async (mode) => {
      u.cx = await br.newContext();
      u.pg = await u.cx.newPage();
      u.errs = []; u.pg.on('pageerror', (e) => u.errs.push(String(e && e.message || e)));
      await u.pg.addInitScript((s) => { for (const k in s) localStorage.setItem(k, s[k]); }, u.ls);
      await u.pg.addInitScript(fakeBackend, { os: u.os, file: u.file, mode });
      await u.pg.goto(URL0); await u.pg.waitForTimeout(1300);
      return u.read();
    };
    u.read = () => u.pg.evaluate((k) => ({
      os: FAKE.os, file: FAKE.file, top: FAKE.top, wish: localStorage.getItem(k),
      auto: !document.getElementById('tog-auto').classList.contains('off'), pin: !document.getElementById('tog-pin').classList.contains('off'),
      refresh: FAKE.calls.filter((c) => c[0] === 'refresh_always_on_top').length, topCalls: FAKE.calls.filter((c) => c[0] === 'set_always_on_top').length,
      sets: FAKE.calls.filter((c) => c[0] === 'set_autostart').length,
    }), WISH);
    // lost = 전원이 바로 나가 이번에 바꾼 화면 저장소가 디스크에 못 간 경우
    u.quit = async (lost) => {
      const r = await u.read(); u.os = r.os; u.file = r.file;
      if (!lost) u.ls = await u.pg.evaluate(() => ({ ...localStorage }));
      await u.cx.close();
    };
    u.click = async (fn) => { await u.pg.evaluate((f) => window[f](), fn); await u.pg.waitForTimeout(150); return u.read(); };
    u.reinstall = () => { u.os = 'none'; };   // 제거 단계는 등록값만 지운다(작업 관리자 끈 표시는 남아 'blocked' 로 읽힌다)
    return u;
  }
  const S = (r) => `윈도우 ${r.os}·스위치 ${r.auto ? '켜짐' : '꺼짐'}·뜻 ${r.wish}·본체 파일 ${r.file}`;
  const T = (r) => `창 ${r.top ? '항상 위' : '풀림'}·스위치 ${r.pin ? '켜짐' : '꺼짐'}·다시 걸기 ${r.refresh}번`;

  // ── ㉠ 항상 위 ──
  {
    const u = await user();
    let r = await u.start(); ok(r.top && r.pin && r.refresh > 0 && r.topCalls === 0, '처음 쓰는 사람: 항상 위 켜짐 그대로', T(r));
    r = await u.click('toggleAlwaysOnTop'); ok(!r.top && !r.pin, '핀 끔', T(r));
    await u.quit(); r = await u.start(); ok(!r.top && !r.pin && r.refresh === 0, '껐다 켜도 풀린 채(다시 걸기 0번)', T(r));
    await u.quit(); r = await u.start(); ok(!r.top && !r.pin, '한 번 더 켜도 풀린 채', T(r));
    r = await u.click('toggleAlwaysOnTop'); ok(r.top && r.pin, '핀 다시 켬', T(r));
    await u.quit(); r = await u.start(); ok(r.top && r.pin && r.refresh > 0, '켠 것도 기억', T(r));
    ok(u.errs.length === 0, '화면 오류 없음', u.errs.join(' / ') || 0);
    await u.quit();
    u.ls.clockPin = '이상한 값'; r = await u.start(); ok(r.top && r.pin, '저장값이 깨졌으면 켜짐(기본값)', T(r)); await u.quit();
    const old = await user({ os: 'on', ls: { alarms: '[]', clockSize: '55', [WISH]: 'on' } });
    r = await old.start(); ok(r.top && r.pin, '1.4.6 에서 올라온 사람: 켜짐 그대로', T(r)); await old.quit();
  }

  // ── ㉡ 끄고 바로 PC 가 꺼짐 ──
  {
    const u = await user({ os: 'on', ls: { alarms: '[]', [WISH]: 'on' } });
    await u.start(); let r = await u.click('toggleAutostart'); ok(r.os === 'none' && !r.auto, '스위치로 끔', S(r));
    await u.quit(true);
    r = await u.start(); ok(r.os === 'none' && !r.auto && r.sets === 0, '화면 저장소가 날아가도 꺼진 채', S(r));
    await u.quit(); r = await u.start(); ok(r.os === 'none' && !r.auto, '그다음에도 꺼진 채', S(r));
    r = await u.click('toggleAutostart'); await u.quit(true); u.reinstall();
    r = await u.start(); ok(r.os === 'on' && r.auto, '켠 뜻도 같은 식으로 남음(덮어 깔면 되살아남)', S(r)); await u.quit();
  }
  { // 본체가 파일을 못 읽으면(답 없음·실패) 아무것도 안 바꾼다 / 못 쓰면 화면 저장소로 예전처럼
    for (const m of ['lose', 'fail']) {
      const u = await user({ os: 'none', file: 'off', ls: { alarms: '[]', [WISH]: 'on' } });
      const r = await u.start({ get_autostart_wish: m }); ok(r.os === 'none' && r.sets === 0 && r.wish === 'on', `뜻 읽기 ${m}: 등록을 안 건드림`, S(r)); await u.quit();
      const w = await user({ os: 'on', ls: { alarms: '[]', [WISH]: 'on' } });
      await w.start({ set_autostart_wish: m }); const q = await w.click('toggleAutostart');
      ok(q.os === 'none' && !q.auto && q.wish === 'off', `뜻 쓰기 ${m}: 끄기는 그대로 됨`, S(q)); await w.quit();
    }
  }

  // ── ㉢ 작업 관리자에서 껐다 다시 켬 → 제거 → 다시 설치 ──
  {
    const u = await user({ os: 'blocked', ls: { alarms: '[]' } });
    let r = await u.start(); ok(r.os === 'blocked' && !r.auto && r.wish === 'off', '작업 관리자에서 끈 사람', S(r)); await u.quit();
    u.os = 'on'; r = await u.start(); ok(r.auto && r.sets === 0, '작업 관리자에서 다시 켬 → 스위치 켜짐', S(r)); await u.quit();
    u.reinstall(); r = await u.start(); ok(r.os === 'on' && r.auto, '제거하고 다시 깔아도 켜진 채', S(r)); await u.quit();
  }
  { // 앱이 켜져 있는 동안 작업 관리자에서 다시 켜고 설정 창을 연 경우
    const u = await user({ os: 'blocked', ls: { alarms: '[]', [WISH]: 'off' } });
    await u.start(); await u.pg.evaluate(() => { FAKE.os = 'on'; openPanel('settings'); }); await u.pg.waitForTimeout(150);
    await u.quit(); u.reinstall();
    const r = await u.start(); ok(r.os === 'on' && r.auto, '설정 창에서 켜진 걸 봤으면 다시 깔아도 켜진 채', S(r)); await u.quit();
  }
  { // 되살리면 안 되는 사람들
    const a = await user({ os: 'on', ls: { alarms: '[]', [WISH]: 'on' } });
    await a.start(); await a.click('toggleAutostart'); await a.quit(); a.reinstall();
    let r = await a.start(); ok(r.os === 'none' && !r.auto, '앱 스위치로 끈 사람은 다시 깔아도 꺼진 채', S(r)); await a.quit();
    const b = await user({ os: 'blocked', ls: { alarms: '[]', [WISH]: 'on' } });
    await b.start(); await b.quit(); r = await b.start(); ok(r.os === 'blocked' && !r.auto && r.sets === 0, '작업 관리자에서 끈 채인 사람은 꺼진 채', S(r)); await b.quit();
    const c = await user({ os: 'on', ls: { alarms: '[]', [WISH]: 'on' } });
    await c.start(); await c.pg.evaluate(() => { openPanel('settings'); toggleAutostart(); }); await c.pg.waitForTimeout(200);
    r = await c.read(); ok(r.os === 'none' && r.wish === 'off' && r.file !== 'on', '설정 창을 열자마자 꺼도 끈 뜻이 이김', S(r)); await c.quit();
  }

  await br.close();
  console.log(`\n${DIST}\n결과: ${pass} 통과 / ${fail} 실패`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('ERR', e); process.exit(2); });
