// 윈도우 자동 시작의 실제 상태 읽기(1.4.6-1, PND-0490).
// 자동 시작 플러그인의 is_enabled 는 켜짐/꺼짐 둘뿐이라 «등록이 지워진 것»(설치 프로그램의 «먼저 제거»)과
// «사용자가 작업 관리자에서 끈 것»을 못 가른다. 앞의 것은 되살려야 하고 뒤의 것은 그대로 둬야 해서 직접 읽는다. 읽기만 한다.
// 판정은 순수 함수라 맥에서도 `rustc --test src/autostart_state.rs` 로 따로 시험한다.

/// `run`: Run 등록값이 있나. `approved`: 작업 관리자가 적는 StartupApproved 값(없으면 None).
/// 작업 관리자 값은 첫 바이트가 홀수면 «사용 안 함»이다(02·06 켬 / 03·07 끔).
/// 끈 표시는 제거 단계가 안 지우므로, 등록값이 없어도 끈 표시가 남아 있으면 사용자가 끈 것으로 본다
/// (다시 등록하면 플러그인이 그 표시까지 «켬»으로 덮어써 버린다).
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

#[cfg(test)]
mod tests {
    use super::judge;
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
