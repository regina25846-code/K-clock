#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager,
};
mod autostart_state;
mod window_math;

use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_updater::UpdaterExt;

// ⚠ 화면(JS)은 onTop 으로 넘겨야 한다 — 타우리가 인자 이름을 카멜로 바꿔 찾고, on_top 으로 오면
// 이 함수까지 오지도 않고 오류로 끝난다(1.4.5 까지 핀을 꺼도 창이 안 풀리던 원인, 1.4.6-1 에서 고침).
#[tauri::command]
fn set_always_on_top(window: tauri::Window, on_top: bool) {
    let _ = window.set_always_on_top(on_top);
    // tao 는 기억해 둔 상태와 같으면 아무것도 안 한다. 실제 창이 그 기억과 어긋나 있어도 누른 대로 되게 한 번 더 직접 건다.
    #[cfg(windows)]
    if let Ok(hwnd) = window.hwnd() {
        put_topmost(hwnd, on_top);
    }
}

// 2026-08-02: tao(Tauri의 Windows 백엔드)의 set_always_on_top는 내부에 저장된 상태값과
// 요청값이 같으면 실제 SetWindowPos 호출 자체를 건너뛴다(WindowFlags::apply_diff의
// diff-empty 조기 리턴, tao 소스로 직접 확인함). 그래서 이미 topmost인 상태에서 계속
// true만 반복 호출하면 아무 효과가 없음 — 다른 항상위 창에 밀려도 절대 다시 안 올라옴.
// false→true로 강제 토글하는 방식으로 처음 고쳤더니 실제로 다시 올라오긴 하는데,
// 매 주기마다 잠깐 항상위가 풀렸다 붙는 게 눈에 보이는 깜빡임으로 나타남(형 실측 확인).
// 그래서 tao의 캐시된 플래그를 아예 우회하고, Win32 SetWindowPos(HWND_TOPMOST)를
// 직접 호출 — 이미 맨 위에 있어도 이 호출 자체는 화면 변화가 없어서 깜빡임 없이
// 매번 진짜로 재적용됨.
#[cfg(windows)]
fn put_topmost(hwnd: windows::Win32::Foundation::HWND, on: bool) {
    use windows::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, HWND_NOTOPMOST, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
    };
    let after = if on { HWND_TOPMOST } else { HWND_NOTOPMOST };
    unsafe {
        let _ = SetWindowPos(hwnd, Some(after), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
    }
}

#[tauri::command]
fn refresh_always_on_top(window: tauri::Window) {
    // 핀을 끈 뒤에 늦게 도착한 «다시 걸기»가 창을 도로 올리지 않게 한다(tao 가 기억하는 핀 상태를 본다).
    if !window.is_always_on_top().unwrap_or(true) {
        return;
    }
    #[cfg(windows)]
    {
        if let Ok(hwnd) = window.hwnd() {
            put_topmost(hwnd, true);
            return;
        }
    }
    // Windows가 아니거나 hwnd 조회 실패 시 폴백(깜빡임 있을 수 있으나 안전한 기존 방식)
    let _ = window.set_always_on_top(false);
    let _ = window.set_always_on_top(true);
}

// 2026-08-02: 알람 소리를 앱에 번들하는 대신, 사용자 자신의 윈도우가 이미 갖고 있는
// 시스템 사운드(C:\Windows\Media 상당 경로)를 그대로 참조하게 해서 저작권 문제를
// 피하면서 소리 선택지를 늘림 — 파일을 앱에 복사/포함하지 않고 경로만 읽는다.
// 드라이브 문자를 하드코딩하면 윈도우를 C: 외 다른 드라이브에 설치한 사용자에게
// 깨지므로, 윈도우가 제공하는 SystemRoot 환경변수로 실제 설치 경로를 물어봄.
#[tauri::command]
fn list_system_sounds() -> Vec<serde_json::Value> {
    let mut sounds = Vec::new();
    #[cfg(windows)]
    {
        let root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string());
        let media_dir = std::path::Path::new(&root).join("Media");
        if let Ok(entries) = std::fs::read_dir(&media_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                let is_wav = path
                    .extension()
                    .map(|e| e.eq_ignore_ascii_case("wav"))
                    .unwrap_or(false);
                if is_wav {
                    if let Some(name) = path.file_stem().and_then(|s| s.to_str()) {
                        // 알람으로 쓰기 적당한 "또렷한" 계열만 남김 — 전체 목록은 너무
                        // 잡다해서 형이 알람/링 계열만 남기라고 지정함(2026-08-02).
                        // ringin/ringout(통화 연결음 계열)은 "ring"에 걸려 같이 들어왔었는데
                        // 알람용으로 안 맞아서 형이 제외 요청함(2026-08-02).
                        let lower = name.to_lowercase();
                        let is_ring_call = lower.contains("ringin") || lower.contains("ringout");
                        if (lower.contains("alarm") || lower.contains("ring")) && !is_ring_call {
                            sounds.push(serde_json::json!({
                                "name": name,
                                "path": path.to_string_lossy().to_string()
                            }));
                        }
                    }
                }
            }
        }
        sounds.sort_by(|a, b| a["name"].as_str().unwrap_or("").cmp(b["name"].as_str().unwrap_or("")));
    }
    sounds
}

// asset protocol의 scope 설정(tauri.conf.json)은 정적 glob이라 드라이브 문자가 바뀌면
// 대응 못 하는 문제가 똑같이 생겨서, 대신 Rust가 직접 바이트를 읽어 IPC로 넘기고
// 프런트엔드에서 그때그때 Blob URL로 재생한다(스코프 설정 자체가 불필요해짐).
#[tauri::command]
fn read_system_sound(path: String) -> Result<Vec<u8>, String> {
    std::fs::read(&path).map_err(|e| e.to_string())
}

#[tauri::command]
fn minimize_window(window: tauri::Window) {
    let _ = window.minimize();
}

#[tauri::command]
fn close_app(app: tauri::AppHandle) {
    app.exit(0);
}

// 메인 창(dist/index.html)이 쓰는 앱 버전.
// About 창은 Rust가 URL 쿼리(about.html?v=…)로 넘겨주지만, 메인 창은 tauri.conf.json 이
// 정적으로 만들기 때문에 쿼리를 끼워넣을 자리가 없다. 그래서 커맨드로 내려준다.
// 화면 쪽에 버전을 하드코딩하면 릴리스마다 빠뜨려서 업데이트 안내가 안 뜬다
// (2026-09-03 실사고: dist/index.html 의 APP_VERSION 이 1.3.10 에 멈춰 있었음).
// core:app:version(getVersion) 대신 자체 커맨드를 쓰는 이유 — 이 앱엔 capabilities/ 가
// 없어서 코어 플러그인 커맨드는 ACL 로 막히고, invoke_handler 에 등록한 자체 커맨드만 동작한다.
#[tauri::command]
fn get_app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

// 업데이트 안내 카드의 "전체 변경 내역" 링크용 — 시스템 기본 브라우저로 연다.
// Cargo.toml에 opener/shell 플러그인이 없어서 다른 커맨드들과 같은 방식(직접 프로세스 실행)으로 처리.
// https:// 스킴만 허용(임의 프로토콜/로컬 파일 경로 실행 방지).
#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://") {
        return Err("invalid_scheme".into());
    }
    #[cfg(windows)]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", &url])
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn hide_window(window: tauri::Window) {
    let _ = window.hide();
}

#[tauri::command]
fn start_dragging(window: tauri::Window) {
    let _ = window.start_dragging();
}

#[tauri::command]
fn get_window_pos(window: tauri::Window) -> (i32, i32) {
    let pos = window.outer_position().unwrap_or(tauri::PhysicalPosition { x: 0, y: 0 });
    let scale = window.scale_factor().unwrap_or(1.0);
    ((pos.x as f64 / scale).round() as i32, (pos.y as f64 / scale).round() as i32)
}

#[tauri::command]
fn set_window_pos(window: tauri::Window, x: i32, y: i32) {
    let _ = window.set_position(tauri::Position::Logical(tauri::LogicalPosition { x: x as f64, y: y as f64 }));
}

#[tauri::command]
fn set_window_height(window: tauri::Window, height: u32) {
    let current = window.outer_size().unwrap_or(tauri::PhysicalSize { width: 300, height: 90 });
    let scale = window.scale_factor().unwrap_or(1.0);
    let cur_w = (current.width as f64 / scale) as u32;
    let _ = window.set_resizable(true);
    let _ = window.set_size(tauri::Size::Logical(tauri::LogicalSize { width: cur_w as f64, height: height as f64 }));
    let _ = window.set_resizable(false);
}

#[tauri::command]
fn set_window_size(window: tauri::Window, width: u32, height: u32) {
    let _ = window.set_resizable(true);
    let _ = window.set_size(tauri::Size::Logical(tauri::LogicalSize { width: width as f64, height: height as f64 }));
    let _ = window.set_resizable(false);
}

// syncWindowWidth()가 예전엔 get_window_pos → set_window_size → set_window_pos 순으로
// IPC 왕복을 3번 했는데, 크기 변경과 위치 변경 사이에 프레임이 끼어들면서 "창이 커졌다가
// 다시 중앙으로 옮겨지는" 2단계 움직임이 눈에 보이는 떨림으로 나타났음(형이 스타일 전환 시
// 발견, 2026-08-02, 오푸스 리뷰로 원인 규명). IPC 왕복을 하나로 합친 1차 수정(set_size+
// set_position을 한 Rust 커맨드 안에서 연달아 호출) 이후에도 형이 떨림을 재확인함 —
// tauri::Window::set_size/set_position은 내부적으로 각각 별도의 SetWindowPos 호출이라
// Rust 함수 하나로 묶어도 OS 입장에서는 여전히 두 번의 창 변경이라 그 사이 리페인트가
// 끼어들 수 있음. Windows에서는 raw SetWindowPos를 x/y/cx/cy 전부 한 번에 넘겨서
// 진짜 단일 OS 호출로 처리(항상위 강제 적용 때 이미 쓰던 것과 같은 FFI 패턴).
#[cfg(windows)]
fn set_window_rect_native(hwnd: windows::Win32::Foundation::HWND, x: i32, y: i32, cx: i32, cy: i32) {
    use windows::Win32::UI::WindowsAndMessaging::{SetWindowPos, SWP_NOACTIVATE, SWP_NOZORDER};
    // 이 호출이 일으키는 WindowEvent::Moved 는 사람이 끈 게 아니다 — 패널을 열 때 창이 커지며
    // 위치가 바뀌면 「방금 놓았다」로 잘못 보고 글자색을 즉시 판정하던 것(PND-0332 ㉣)을 막는다.
    mark_self_move();
    unsafe {
        let _ = SetWindowPos(hwnd, None, x, y, cx, cy, SWP_NOZORDER | SWP_NOACTIVATE);
    }
}

#[tauri::command]
fn set_window_rect(window: tauri::Window, x: i32, y: i32, width: u32, height: u32) {
    #[cfg(windows)]
    {
        if let Ok(hwnd) = window.hwnd() {
            let scale = window.scale_factor().unwrap_or(1.0);
            let px = (x as f64 * scale).round() as i32;
            let py = (y as f64 * scale).round() as i32;
            let pw = (width as f64 * scale).round() as i32;
            let ph = (height as f64 * scale).round() as i32;
            let _ = window.set_resizable(true);
            set_window_rect_native(hwnd, px, py, pw, ph);
            let _ = window.set_resizable(false);
            return;
        }
    }
    let _ = window.set_resizable(true);
    let _ = window.set_size(tauri::Size::Logical(tauri::LogicalSize { width: width as f64, height: height as f64 }));
    let _ = window.set_position(tauri::Position::Logical(tauri::LogicalPosition { x: x as f64, y: y as f64 }));
    let _ = window.set_resizable(false);
}

// ── 글자색 자동(카멜레온, 1.4.3-2, PND-0330) ──
// 시계 창 "바로 바깥" 테두리 띠 네 줄을 화면에서 복사해 평균 밝기(0~255)를 돌려준다.
// 창 안쪽(=창 뒤)을 읽으려면 우리 창을 캡처에서 빼야 하는데(WDA_EXCLUDEFROMCAPTURE),
// 그러면 형의 스크린샷·녹화·화면공유에서도 시계가 사라진다. 바깥 띠만 읽으면 우리 창이
// 섞이지 않으므로 뺄 필요가 없고, GDI BitBlt 라 노란 캡처 테두리·권한 창도 없다.
// - 패널이 열려 있으면 아래쪽 띠는 건너뛰고, 옆 띠는 시계 높이까지만 읽는다(패널 옆이 아니라 시계 옆).
// - 띠는 창이 있는 모니터 안으로 잘라낸다 → 화면 가장자리·모니터 밖에 걸쳐도 그 모니터 것만 읽는다.
// - 좌표는 전부 물리 픽셀(GetWindowRect·GetMonitorInfo·화면 DC 가 같은 기준) → DPI 배율과 무관.
// - 무엇이든 실패하면 None → 화면 쪽은 지금 색을 그대로 둔다.
#[cfg(windows)]
fn sample_ring_luma(hwnd: windows::Win32::Foundation::HWND, clock_px: i32, panel_open: bool) -> Option<(f64, i32, i32)> {
    use windows::Win32::Foundation::RECT;
    use windows::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GdiFlush, GetDC, GetMonitorInfoW,
        MonitorFromWindow, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
        DIB_RGB_COLORS, MONITORINFO, MONITOR_DEFAULTTONEAREST, SRCCOPY,
    };
    use windows::Win32::UI::WindowsAndMessaging::{GetWindowRect, IsIconic, IsWindowVisible};

    const GAP: i32 = 2; // 창 가장자리 안티에일리어싱을 피하는 여유
    const T: i32 = 6; // 띠 두께(px)
    const MAX_SIDE: i32 = 2000; // 비정상 크기 방어

    unsafe {
        if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
            return None;
        }
        let mut wr = RECT::default();
        GetWindowRect(hwnd, &mut wr).ok()?;
        if wr.right <= wr.left || wr.bottom <= wr.top {
            return None;
        }
        let mon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        let mut mi = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
        if !GetMonitorInfoW(mon, &mut mi).as_bool() {
            return None;
        }
        let m = mi.rcMonitor;
        let win_h = wr.bottom - wr.top;
        let side_h = if clock_px > 0 && clock_px < win_h { clock_px } else { win_h };
        let side_bottom = wr.top + side_h;
        let mut strips: Vec<RECT> = vec![
            // 위
            RECT { left: wr.left - GAP - T, top: wr.top - GAP - T, right: wr.right + GAP + T, bottom: wr.top - GAP },
            // 왼쪽 (시계 높이까지)
            RECT { left: wr.left - GAP - T, top: wr.top - GAP, right: wr.left - GAP, bottom: side_bottom + GAP },
            // 오른쪽 (시계 높이까지)
            RECT { left: wr.right + GAP, top: wr.top - GAP, right: wr.right + GAP + T, bottom: side_bottom + GAP },
        ];
        if !panel_open {
            strips.push(RECT { left: wr.left - GAP - T, top: wr.bottom + GAP, right: wr.right + GAP + T, bottom: wr.bottom + GAP + T });
        }

        let screen = GetDC(None);
        if screen.is_invalid() {
            return None;
        }
        let mut sum = 0.0f64;
        let mut count = 0u64;
        for r in strips.iter() {
            // 모니터 안으로 자르기
            let x0 = r.left.max(m.left);
            let y0 = r.top.max(m.top);
            let x1 = r.right.min(m.right);
            let y1 = r.bottom.min(m.bottom);
            let w = x1 - x0;
            let h = y1 - y0;
            if w <= 0 || h <= 0 || w > MAX_SIDE || h > MAX_SIDE {
                continue;
            }
            let mem = CreateCompatibleDC(Some(screen));
            if mem.is_invalid() {
                continue;
            }
            let mut bmi = BITMAPINFO::default();
            bmi.bmiHeader = BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -h, // 위에서 아래로
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            };
            let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
            let bmp = match CreateDIBSection(Some(mem), &bmi, DIB_RGB_COLORS, &mut bits, None, 0) {
                Ok(b) if !b.is_invalid() && !bits.is_null() => b,
                Ok(b) => {
                    if !b.is_invalid() {
                        let _ = DeleteObject(b.into());
                    }
                    let _ = DeleteDC(mem);
                    continue;
                }
                Err(_) => {
                    let _ = DeleteDC(mem);
                    continue;
                }
            };
            let old = SelectObject(mem, bmp.into());
            if BitBlt(mem, 0, 0, w, h, Some(screen), x0, y0, SRCCOPY).is_ok() {
                // DIB 비트를 직접 읽기 전에 GDI 가 미뤄 둔 그리기를 끝낸다(MS 문서 권고, PND-0332 ㉥).
                let _ = GdiFlush();
                let px = std::slice::from_raw_parts(bits as *const u8, (w as usize) * (h as usize) * 4);
                // BGRA, 두 칸 건너 하나씩만 봐도 평균엔 충분하다
                let mut i = 0usize;
                while i + 3 < px.len() {
                    let b = px[i] as f64;
                    let g = px[i + 1] as f64;
                    let r = px[i + 2] as f64;
                    sum += 0.299 * r + 0.587 * g + 0.114 * b;
                    count += 1;
                    i += 8;
                }
            }
            SelectObject(mem, old);
            let _ = DeleteObject(bmp.into());
            let _ = DeleteDC(mem);
        }
        ReleaseDC(None, screen);
        if count == 0 {
            return None;
        }
        let v = sum / count as f64;
        // 창 위치도 같이 돌려준다 — 화면 쪽이 "끌고 다니는 중"인지 판단하는 데 쓴다.
        if v.is_finite() { Some((v, wr.left, wr.top)) } else { None }
    }
}

// JS 가 1~2초마다 부른다. async 라 메인(UI) 스레드를 막지 않는다.
// 돌려주는 값: [평균 밝기 0~255, 창 왼쪽 x, 창 위 y](물리 픽셀). 못 읽으면 null.
// 실패·패닉은 전부 None 으로 삼킨다 — 이 기능 때문에 앱이 죽으면 안 된다.
// ⚠ catch_unwind 는 panic="unwind" 일 때만 듣는다. 1.4.4 까지 src-tauri/.cargo/config.toml [profile.release] 가
//   panic="abort" 라 이 줄이 무효였다(PND-0332 ㉠) → 1.4.5-1 에서 abort 를 뺐다.
#[tauri::command]
async fn sample_backdrop_luma(window: tauri::Window, clock_h: f64, panel_open: bool) -> Option<(f64, i32, i32)> {
    #[cfg(windows)]
    {
        if !window.is_visible().unwrap_or(false) || window.is_minimized().unwrap_or(true) {
            return None;
        }
        let hwnd = window.hwnd().ok()?;
        let scale = window.scale_factor().unwrap_or(1.0);
        let clock_px = if clock_h.is_finite() && clock_h > 0.0 { (clock_h * scale).round() as i32 } else { 0 };
        return std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| sample_ring_luma(hwnd, clock_px, panel_open)))
            .ok()
            .flatten();
    }
    #[cfg(not(windows))]
    {
        let _ = (window, clock_h, panel_open);
        None
    }
}

// 창 크기를 바꾸면서 가로 가운데를 유지한다(1.4.3-3, PND-0330 — 1번 모니터 점프 수정).
// 예전엔 화면(JS)이 get_window_pos 로 논리 좌표를 받아 가운데를 계산하고 x 를 Math.max(0,…)
// 로 막은 뒤 set_window_rect 로 보냈다. 메인 왼쪽 모니터는 x 가 음수라 매번 x=0(메인)으로
// 끌려갔다. 이제 위치 계산은 전부 여기서 물리 픽셀로 하고, 가두는 범위는 창이 있는 모니터다.
// 화면은 원하는 크기(논리 px)만 넘긴다.
// 드래그 끝 감지 상태(1.4.3-4). 이동 알림은 메인 스레드에서 오고, 확인은 작은 스레드가 30ms 마다 한다.
static LAST_MOVE_MS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static MOVE_PENDING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
// 앱이 스스로 창을 옮긴 시각 + 여유(window_math::SELF_MOVE_GRACE_MS). 이 시각 전의 Moved 는 무시한다(PND-0332 ㉣).
static SELF_MOVE_UNTIL_MS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
// 드래그 끝 확인 스레드 — 끌고 있지 않을 땐 잠들어(park) 있다가 Moved 가 오면 깨운다(PND-0332 ㉤, 예전엔 30ms 마다 상시).
static MOVE_WATCHER: std::sync::OnceLock<std::thread::Thread> = std::sync::OnceLock::new();
#[allow(dead_code)]
fn mark_self_move() {
    SELF_MOVE_UNTIL_MS.store(now_ms() + window_math::SELF_MOVE_GRACE_MS, std::sync::atomic::Ordering::Relaxed);
}
fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}
// 마우스 버튼이 눌려 있나(물리 왼쪽·오른쪽 둘 다 봄 — 버튼을 바꿔 쓰는 사람도 있다).
fn mouse_button_down() -> bool {
    #[cfg(windows)]
    {
        use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON};
        let (l, r) = unsafe { (GetAsyncKeyState(VK_LBUTTON.0 as i32), GetAsyncKeyState(VK_RBUTTON.0 as i32)) };
        ((l as u16) & 0x8000 != 0) || ((r as u16) & 0x8000 != 0)
    }
    #[cfg(not(windows))]
    {
        false
    }
}
fn start_move_end_watcher(app: tauri::AppHandle) {
    let spawned = std::thread::Builder::new().name("kclock-move-end".into()).spawn(move || loop {
        let pending = MOVE_PENDING.load(std::sync::atomic::Ordering::Relaxed);
        if !pending {
            // 할 일이 없으면 잔다. unpark 가 먼저 와도 park 는 바로 돌아오므로 놓치지 않는다(가짜로 깨어도 위에서 다시 본다).
            std::thread::park();
            continue;
        }
        std::thread::sleep(std::time::Duration::from_millis(window_math::MOVE_END_POLL_MS));
        let last = LAST_MOVE_MS.load(std::sync::atomic::Ordering::Relaxed);
        if window_math::move_end_due(pending, now_ms(), last, mouse_button_down()) {
            MOVE_PENDING.store(false, std::sync::atomic::Ordering::Relaxed);
            if let Some(win) = app.get_webview_window("main") {
                // 화면 쪽에 "방금 놓았다"를 알린다. 함수가 없으면(구버전 화면) 아무 일도 안 한다.
                let _ = win.eval("window.kcOnMoveEnd && window.kcOnMoveEnd()");
            }
        }
    });
    if let Ok(handle) = spawned {
        let _ = MOVE_WATCHER.set(handle.thread().clone());
    }
}

#[tauri::command]
fn resize_keep_center(window: tauri::Window, width: f64, height: f64) {
    let scale = window.scale_factor().unwrap_or(1.0);
    let pos = match window.outer_position() { Ok(p) => p, Err(_) => return };
    let size = match window.outer_size() { Ok(s) => s, Err(_) => return };
    let mon = window.current_monitor().ok().flatten().map(|m| {
        let p = m.position();
        let s = m.size();
        (p.x, p.y, s.width as i32, s.height as i32)
    });
    let (x, y, w, h) = window_math::keep_center_rect(
        (pos.x, pos.y, size.width as i32, size.height as i32),
        window_math::to_phys(width, scale),
        window_math::to_phys(height, scale),
        mon,
    );
    #[cfg(windows)]
    {
        if let Ok(hwnd) = window.hwnd() {
            let _ = window.set_resizable(true);
            set_window_rect_native(hwnd, x, y, w, h);
            let _ = window.set_resizable(false);
            return;
        }
    }
    let _ = window.set_resizable(true);
    let _ = window.set_size(tauri::Size::Physical(tauri::PhysicalSize { width: w as u32, height: h as u32 }));
    let _ = window.set_position(tauri::Position::Physical(tauri::PhysicalPosition { x, y }));
    let _ = window.set_resizable(false);
}

#[tauri::command]
fn set_autostart(app: tauri::AppHandle, enabled: bool) {
    let mgr = app.autolaunch();
    if enabled { let _ = mgr.enable(); } else { let _ = mgr.disable(); }
    #[cfg(windows)]
    autostart_state::flush();
}

// 사용자가 고른 자동 시작 뜻을 앱 설정 폴더의 작은 파일에 바로 적고 읽는다(PND-0500, 이유는 autostart_state.rs).
#[tauri::command]
fn set_autostart_wish(app: tauri::AppHandle, on: bool) -> Result<(), String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    autostart_state::save_wish(&dir, on).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_autostart_wish(app: tauri::AppHandle) -> Result<Option<&'static str>, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    autostart_state::load_wish(&dir).map_err(|e| e.to_string())
}

// "on" 켜짐 / "blocked" 사용자가 작업 관리자에서 끔 / "none" 등록이 없음. 못 읽으면 오류(화면은 아무것도 안 바꾼다).
#[tauri::command]
fn get_autostart_state(app: tauri::AppHandle) -> Result<&'static str, String> {
    #[cfg(windows)]
    {
        autostart_state::read(&app.package_info().name)
    }
    #[cfg(not(windows))]
    {
        app.autolaunch().is_enabled().map(|on| if on { "on" } else { "none" }).map_err(|e| e.to_string())
    }
}

#[tauri::command]
fn close_about(app: tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("about") {
        let _ = win.destroy();
    }
}

// About 창 다크/라이트 자동전환용 — K-Clock엔 다크/라이트 토글이 없고 "밝기"(0~255)
// 슬라이더만 있어서, 프론트에서 슬라이더 바뀔 때마다 set_brightness로 이 값을 갱신해두고
// About 창을 열 때 그 값을 쿼리파라미터로 넘긴다(about.html이 127 이하면 다크로 렌더).
#[tauri::command]
fn set_brightness(state: tauri::State<std::sync::Mutex<u8>>, value: u8) {
    *state.lock().unwrap() = value;
}

#[tauri::command]
fn open_about(app: tauri::AppHandle, brightness: tauri::State<std::sync::Mutex<u8>>) {
    if let Some(win) = app.get_webview_window("about") {
        let _ = win.set_focus();
        return;
    }
    let b = *brightness.lock().unwrap();
    let _ = tauri::WebviewWindowBuilder::new(
        &app,
        "about",
        tauri::WebviewUrl::App(format!("about.html?v={}&b={}", env!("CARGO_PKG_VERSION"), b).into()),
    )
    .title("프로그램 정보")
    // 카드 320px + about.html의 body padding(좌우 28px) = 376.
    // 그림자가 창 밖으로 나가면 OS 창 경계에서 직선으로 잘려 모서리가 각져 보이므로
    // 창은 반드시 카드보다 그림자 여백만큼 커야 한다(2026-08-25).
    // 높이는 로드 직후 syncAboutHeight()가 실측값으로 다시 맞춘다.
    .inner_size(376.0, 525.0)
    .resizable(false)
    .decorations(false)
    .transparent(true)
    // 메인 시계창(tauri.conf.json)엔 이미 shadow:false가 있는데 여기(Rust로 동적 생성하는
    // 창)엔 빠져있었음 — Windows 기본 각진 창 그림자가 새로 그린 둥근 CSS 그림자와 겹쳐서
    // 카드 옆으로 각진 그림자가 튀어나와 보이는 원인(2026-08-24 형 실기 확인으로 발견).
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .center()
    .build()
    .map(|win| { let _ = win.center(); });
}

// 프로그램 정보 창의 "업데이트 확인" 버튼이 실제로 호출하는 명령 — 이전엔 시작 시 조용히
// 한 번 백그라운드 체크만 하고(update-available 이벤트도 프론트에서 아무도 안 들어서
// 무용지물이었음) 버튼 자체는 disabled + 고정 텍스트라 눌러도 아무 일도 안 일어났음.
// 업데이트를 찾으면 바로 다운로드+설치까지 진행하고 재시작(Windows는 설치 단계에서
// 앱이 자동 종료됨 — Tauri 공식 문서에 명시된 동작).
#[tauri::command]
async fn check_for_update(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let updater = app.updater().map_err(|e| e.to_string())?;
    let update = updater.check().await.map_err(|e| e.to_string())?;
    match update {
        Some(update) => {
            let version = update.version.clone();
            update
                .download_and_install(|_, _| {}, || {})
                .await
                .map_err(|e| e.to_string())?;
            app.restart();
            Ok(Some(version))
        }
        None => Ok(None),
    }
}

fn main() {
    tauri::Builder::default()
        .manage(std::sync::Mutex::new(220u8))
        .plugin(tauri_plugin_window_state::Builder::default()
            .with_state_flags(tauri_plugin_window_state::StateFlags::POSITION | tauri_plugin_window_state::StateFlags::SIZE)
            .build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, None))
        .setup(|app| {
            start_move_end_watcher(app.handle().clone());
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                if let Ok(updater) = handle.updater() {
                    if let Ok(Some(update)) = updater.check().await {
                        let _ = handle.emit("update-available", update.version);
                    }
                }
            });

            let show = MenuItem::with_id(app, "show", "K-Clock 보이기", true, None::<&str>)?;
            let sep1 = PredefinedMenuItem::separator(app)?;
            let settings = MenuItem::with_id(app, "settings", "설정", true, None::<&str>)?;
            let info = MenuItem::with_id(app, "info", "프로그램 정보", true, None::<&str>)?;
            let sep2 = PredefinedMenuItem::separator(app)?;
            let quit = MenuItem::with_id(app, "quit", "프로그램 종료", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &sep1, &settings, &info, &sep2, &quit])?;

            TrayIconBuilder::with_id("main")
                .icon(app.default_window_icon().unwrap().clone())
                .menu(&menu)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "quit" => app.exit(0),
                    "show" => {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    }
                    "settings" => {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.show();
                            let _ = win.set_focus();
                            let _ = win.eval("openPanel('settings')");
                        }
                    }
                    "info" => {
                        open_about(app.clone(), app.state::<std::sync::Mutex<u8>>());
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(win) = app.get_webview_window("main") {
                            if win.is_visible().unwrap_or(false) {
                                let _ = win.hide();
                            } else {
                                let _ = win.show();
                                let _ = win.set_focus();
                            }
                        }
                    }
                })
                .build(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Moved(_) = event {
                if window.label() == "main" {
                    let now = now_ms();
                    if window_math::is_self_move(now, SELF_MOVE_UNTIL_MS.load(std::sync::atomic::Ordering::Relaxed)) {
                        return;
                    }
                    LAST_MOVE_MS.store(now, std::sync::atomic::Ordering::Relaxed);
                    MOVE_PENDING.store(true, std::sync::atomic::Ordering::Relaxed);
                    if let Some(t) = MOVE_WATCHER.get() {
                        t.unpark();
                    }
                }
                return;
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "about" {
                    return;
                }
                window.hide().unwrap();
                api.prevent_close();
            }
        })
        .invoke_handler(tauri::generate_handler![
            set_always_on_top,
            minimize_window,
            close_app,
            get_app_version,
            open_url,
            hide_window,
            set_window_height,
            set_window_size,
            set_window_rect,
            get_window_pos,
            set_window_pos,
            start_dragging,
            set_autostart,
            get_autostart_state,
            set_autostart_wish,
            get_autostart_wish,
            open_about,
            close_about,
            set_brightness,
            check_for_update,
            refresh_always_on_top,
            list_system_sounds,
            read_system_sound,
            sample_backdrop_luma,
            resize_keep_center,
        ])
        .run(tauri::generate_context!())
        .expect("K-Clock 실행 실패");
}
