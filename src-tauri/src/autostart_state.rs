// 윈도우 자동 시작의 실제 상태 읽기(1.4.6-1, PND-0490).
// 자동 시작 플러그인의 is_enabled 는 켜짐/꺼짐 둘뿐이라 «등록이 지워진 것»(설치 프로그램의 «먼저 제거»)과
// «사용자가 작업 관리자에서 끈 것»을 못 가른다. 앞의 것은 되살려야 하고 뒤의 것은 그대로 둬야 해서 직접 읽는다. 읽기만 한다.
// 판정은 순수 함수라 맥에서도 `rustc --test src/autostart_state.rs` 로 따로 시험한다.

/// `run`: Run 등록값이 있나. `approved`: 작업 관리자가 적는 StartupApproved 값(없으면 None).
/// 작업 관리자 값은 첫 바이트가 홀수면 «사용 안 함»이다(02·06 켬 / 03·07 끔).
/// 끈 표시는 제거 단계가 안 지우므로, 등록값이 없어도 끈 표시가 남아 있으면 사용자가 끈 것으로 본다
/// (다시 등록하면 플러그인이 그 표시까지 «켬»으로 덮어써 버린다).
#[cfg(any(windows, test))]
pub fn judge(run: bool, approved: Option<&[u8]>) -> &'static str {
    let blocked = approved.and_then(|b| b.first()).is_some_and(|b| b & 1 == 1);
    if blocked {
        "blocked"
    } else if run {
        "on"
    } else {
        "none"
    }
}

/// `name` 은 플러그인이 등록할 때 쓰는 이름(앱 이름)과 같아야 한다. 못 읽으면 Err — 부른 쪽은 아무것도 바꾸지 않는다.
#[cfg(windows)]
pub fn read(name: &str) -> Result<&'static str, String> {
    use windows::core::{w, HSTRING, PCWSTR};
    use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
    use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_NOEXPAND, RRF_RT_ANY};

    // 값이 없으면 None. 작업 관리자 값은 12바이트, 등록값은 경로라 넉넉히 잡는다.
    fn value(key: PCWSTR, name: &HSTRING) -> Result<Option<Vec<u8>>, String> {
        let mut buf = vec![0u8; 66_000];
        let mut len = buf.len() as u32;
        let r = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                key,
                name,
                RRF_RT_ANY | RRF_NOEXPAND,
                None,
                Some(buf.as_mut_ptr() as *mut core::ffi::c_void),
                Some(&mut len),
            )
        };
        if r == ERROR_SUCCESS {
            buf.truncate(len as usize);
            Ok(Some(buf))
        } else if r == ERROR_FILE_NOT_FOUND {
            Ok(None)
        } else {
            Err(format!("registry_{}", r.0))
        }
    }

    let name = HSTRING::from(name);
    let run = value(w!("Software\\Microsoft\\Windows\\CurrentVersion\\Run"), &name)?;
    let approved = value(
        w!("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run"),
        &name,
    )?;
    Ok(judge(run.is_some(), approved.as_deref()))
}

/// 등록을 바꾼 것을 디스크까지 바로 내린다 — 레지스트리도 몇 초 늦게 써져서, 바로 전원이 나가면 지운 등록이 되살아날 수 있다.
#[cfg(windows)]
pub fn flush() {
    use windows::Win32::System::Registry::{RegFlushKey, HKEY_CURRENT_USER};
    let _ = unsafe { RegFlushKey(HKEY_CURRENT_USER) };
}

const WISH_FILE: &str = "autostart_wish";

/// 사용자가 고른 뜻(켬/끔)을 `dir` 안 작은 파일에 바로 적는다(PND-0500). 화면 저장소(localStorage)는 디스크에
/// 몇 초 늦게 써져서 그 사이 PC 가 꺼지면 옛 뜻이 남는다. 옆 파일에 다 쓰고 디스크까지 내린 뒤 이름을 바꿔, 중간에 꺼져도 반쪽이 안 남는다.
pub fn save_wish(dir: &std::path::Path, on: bool) -> std::io::Result<()> {
    use std::io::Write;
    std::fs::create_dir_all(dir)?;
    let tmp = dir.join(format!("{WISH_FILE}.tmp"));
    let mut f = std::fs::File::create(&tmp)?;
    f.write_all(if on { b"on" } else { b"off" })?;
    f.sync_all()?;
    drop(f);
    std::fs::rename(&tmp, dir.join(WISH_FILE))
}

/// 적어 둔 뜻. 아직 없거나 내용이 깨졌으면 None(화면 저장소 값을 쓴다). 있는데 못 읽으면 Err — 부른 쪽은 아무것도 바꾸지 않는다.
pub fn load_wish(dir: &std::path::Path) -> std::io::Result<Option<&'static str>> {
    match std::fs::read(dir.join(WISH_FILE)) {
        Ok(b) if b == b"on" => Ok(Some("on")),
        Ok(b) if b == b"off" => Ok(Some("off")),
        Ok(_) => Ok(None),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

#[cfg(test)]
mod tests {
    use super::{judge, load_wish, save_wish, WISH_FILE};

    #[test]
    fn wish_file() {
        let dir = std::env::temp_dir().join(format!("kclock-wish-{}", std::process::id())).join("새 폴더");
        assert_eq!(load_wish(&dir).unwrap(), None); // 폴더도 없는 첫 시작
        save_wish(&dir, true).unwrap();
        assert_eq!(load_wish(&dir).unwrap(), Some("on"));
        save_wish(&dir, false).unwrap(); // 덮어쓰기
        assert_eq!(load_wish(&dir).unwrap(), Some("off"));
        // 쓰다 만 옆 파일이 남아도 적어 둔 뜻은 그대로, 다음 저장도 된다
        std::fs::write(dir.join(format!("{WISH_FILE}.tmp")), b"o").unwrap();
        assert_eq!(load_wish(&dir).unwrap(), Some("off"));
        save_wish(&dir, true).unwrap();
        assert_eq!(load_wish(&dir).unwrap(), Some("on"));
        std::fs::write(dir.join(WISH_FILE), b"").unwrap(); // 깨진 내용
        assert_eq!(load_wish(&dir).unwrap(), None);
        // 있는데 못 읽음(폴더가 그 자리에) → 오류
        let bad = dir.join("bad");
        std::fs::create_dir_all(bad.join(WISH_FILE)).unwrap();
        assert!(load_wish(&bad).is_err());
        std::fs::remove_dir_all(dir.parent().unwrap()).unwrap();
    }

    const ON: [u8; 12] = [2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const OFF: [u8; 12] = [3, 0, 0, 0, 0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0xd9, 1];

    #[test]
    fn registered() {
        assert_eq!(judge(true, None), "on");
        assert_eq!(judge(true, Some(&ON)), "on");
        assert_eq!(judge(true, Some(&[6, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])), "on");
    }
    #[test]
    fn turned_off_in_task_manager() {
        assert_eq!(judge(true, Some(&OFF)), "blocked");
        assert_eq!(judge(true, Some(&[7, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0])), "blocked");
        // 끈 뒤 설치 프로그램이 등록값만 지운 경우 — 되살리면 안 된다
        assert_eq!(judge(false, Some(&OFF)), "blocked");
    }
    #[test]
    fn entry_missing() {
        assert_eq!(judge(false, None), "none");
        assert_eq!(judge(false, Some(&ON)), "none");
    }
    #[test]
    fn empty_value_is_not_off() {
        assert_eq!(judge(true, Some(&[])), "on");
    }
}
