use std::{
    path::{Path, PathBuf},
    sync::Mutex,
};

#[cfg(windows)]
const ENTRY_NAME: &str = "easygit";
static AUTOSTART_LOCK: Mutex<()> = Mutex::new(());

fn normalize_exe_path(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() {
        return Err("无法解析当前程序的绝对路径。".to_owned());
    }
    let raw = path
        .to_str()
        .ok_or_else(|| "当前程序路径包含无法处理的字符。".to_owned())?;
    if raw.trim().is_empty() || raw.contains(['\0', '\r', '\n']) {
        return Err("当前程序路径无效。".to_owned());
    }
    #[cfg(windows)]
    {
        if let Some(unc) = raw.strip_prefix(r"\\?\UNC\") {
            return Ok(PathBuf::from(format!(r"\\{unc}")));
        }
        if let Some(stripped) = raw.strip_prefix(r"\\?\") {
            return Ok(PathBuf::from(stripped));
        }
    }
    Ok(path.to_path_buf())
}

fn current_exe_path() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|error| format!("无法获取当前程序路径：{error}"))?;
    normalize_exe_path(&exe)
}

#[cfg(any(windows, test))]
fn format_windows_command(exe_path: &Path) -> Result<String, String> {
    let normalized = normalize_exe_path(exe_path)?;
    let raw = normalized
        .to_str()
        .ok_or_else(|| "当前程序路径包含无法处理的字符。".to_owned())?;
    if raw.contains('"') {
        return Err("当前程序路径包含无效引号，无法配置开机自启。".to_owned());
    }
    Ok(format!("\"{raw}\""))
}

#[cfg(any(windows, test))]
fn is_startup_approved_disabled(data: &[u8]) -> bool {
    // Windows Explorer stores a 12-byte StartupApproved flag where leading 0x02/0x06 means enabled
    // and values such as 0x03 mean disabled in Task Manager / Windows Settings.
    data.first()
        .is_some_and(|&flag| !matches!(flag, 0x02 | 0x06))
}

#[cfg(windows)]
mod platform {
    use super::{format_windows_command, is_startup_approved_disabled, ENTRY_NAME};
    use std::path::Path;
    use windows_sys::Win32::{
        Foundation::{ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND, ERROR_SUCCESS},
        System::Registry::{
            RegCloseKey, RegCreateKeyExW, RegDeleteValueW, RegOpenKeyExW, RegQueryValueExW,
            RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_QUERY_VALUE, KEY_SET_VALUE, REG_BINARY,
            REG_EXPAND_SZ, REG_OPTION_NON_VOLATILE, REG_SZ, REG_VALUE_TYPE,
        },
    };

    pub(super) struct RegistryPaths<'a> {
        pub(super) run_subkey: &'a str,
        pub(super) approved_subkey: &'a str,
    }

    pub(super) const DEFAULT_PATHS: RegistryPaths<'static> = RegistryPaths {
        run_subkey: r"Software\Microsoft\Windows\CurrentVersion\Run",
        approved_subkey: r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run",
    };

    struct RegKey(HKEY);

    impl Drop for RegKey {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    RegCloseKey(self.0);
                }
            }
        }
    }

    pub(super) fn to_wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn win32_error(action: &str, code: u32) -> String {
        format!(
            "{action}：{}",
            std::io::Error::from_raw_os_error(code as i32)
        )
    }

    fn open_key(subkey: &str, access: u32) -> Result<Option<RegKey>, String> {
        let wide = to_wide(subkey);
        let mut handle: HKEY = std::ptr::null_mut();
        let status =
            unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, wide.as_ptr(), 0, access, &mut handle) };
        if status == ERROR_SUCCESS {
            Ok(Some(RegKey(handle)))
        } else if status == ERROR_FILE_NOT_FOUND || status == ERROR_PATH_NOT_FOUND {
            Ok(None)
        } else {
            Err(win32_error("无法打开开机自启注册表项", status))
        }
    }

    fn create_key(subkey: &str, access: u32) -> Result<RegKey, String> {
        let wide = to_wide(subkey);
        let mut handle: HKEY = std::ptr::null_mut();
        let status = unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                wide.as_ptr(),
                0,
                std::ptr::null(),
                REG_OPTION_NON_VOLATILE,
                access,
                std::ptr::null(),
                &mut handle,
                std::ptr::null_mut(),
            )
        };
        if status == ERROR_SUCCESS {
            Ok(RegKey(handle))
        } else {
            Err(win32_error("无法创建开机自启注册表项", status))
        }
    }

    fn query_string_value(key: &RegKey, name: &str) -> Result<Option<String>, String> {
        let wide_name = to_wide(name);
        let mut kind: REG_VALUE_TYPE = 0;
        let mut size: u32 = 0;
        let status = unsafe {
            RegQueryValueExW(
                key.0,
                wide_name.as_ptr(),
                std::ptr::null(),
                &mut kind,
                std::ptr::null_mut(),
                &mut size,
            )
        };
        if status == ERROR_FILE_NOT_FOUND || status == ERROR_PATH_NOT_FOUND {
            return Ok(None);
        }
        if status != ERROR_SUCCESS {
            return Err(win32_error("无法读取开机自启状态", status));
        }
        if kind != REG_SZ && kind != REG_EXPAND_SZ {
            return Ok(None);
        }
        if size == 0 {
            return Ok(Some(String::new()));
        }
        let mut buffer = vec![0u16; (size as usize).div_ceil(2)];
        let mut actual_size = (buffer.len() * 2) as u32;
        let status = unsafe {
            RegQueryValueExW(
                key.0,
                wide_name.as_ptr(),
                std::ptr::null(),
                &mut kind,
                buffer.as_mut_ptr().cast(),
                &mut actual_size,
            )
        };
        if status == ERROR_FILE_NOT_FOUND || status == ERROR_PATH_NOT_FOUND {
            return Ok(None);
        }
        if status != ERROR_SUCCESS {
            return Err(win32_error("无法读取开机自启状态", status));
        }
        let len = (actual_size as usize / 2).min(buffer.len());
        let trimmed_len = buffer[..len]
            .iter()
            .position(|&unit| unit == 0)
            .unwrap_or(len);
        Ok(Some(String::from_utf16_lossy(&buffer[..trimmed_len])))
    }

    fn query_binary_value(key: &RegKey, name: &str) -> Result<Option<Vec<u8>>, String> {
        let wide_name = to_wide(name);
        let mut kind: REG_VALUE_TYPE = 0;
        let mut size: u32 = 0;
        let status = unsafe {
            RegQueryValueExW(
                key.0,
                wide_name.as_ptr(),
                std::ptr::null(),
                &mut kind,
                std::ptr::null_mut(),
                &mut size,
            )
        };
        if status == ERROR_FILE_NOT_FOUND || status == ERROR_PATH_NOT_FOUND {
            return Ok(None);
        }
        if status != ERROR_SUCCESS {
            return Err(win32_error("无法读取系统启动项审批状态", status));
        }
        if kind != REG_BINARY {
            return Ok(None);
        }
        let mut buffer = vec![0u8; size as usize];
        let mut actual_size = size;
        let status = unsafe {
            RegQueryValueExW(
                key.0,
                wide_name.as_ptr(),
                std::ptr::null(),
                &mut kind,
                buffer.as_mut_ptr(),
                &mut actual_size,
            )
        };
        if status == ERROR_FILE_NOT_FOUND || status == ERROR_PATH_NOT_FOUND {
            return Ok(None);
        }
        if status != ERROR_SUCCESS {
            return Err(win32_error("无法读取系统启动项审批状态", status));
        }
        buffer.truncate(actual_size as usize);
        Ok(Some(buffer))
    }

    fn delete_optional_value(subkey: &str, name: &str) -> Result<(), String> {
        let Some(key) = open_key(subkey, KEY_SET_VALUE)? else {
            return Ok(());
        };
        let wide_name = to_wide(name);
        let status = unsafe { RegDeleteValueW(key.0, wide_name.as_ptr()) };
        if status == ERROR_SUCCESS
            || status == ERROR_FILE_NOT_FOUND
            || status == ERROR_PATH_NOT_FOUND
        {
            Ok(())
        } else {
            Err(win32_error("无法删除开机自启注册表项", status))
        }
    }

    pub(super) fn is_enabled_at(
        paths: &RegistryPaths<'_>,
        entry_name: &str,
    ) -> Result<bool, String> {
        let Some(run_key) = open_key(paths.run_subkey, KEY_QUERY_VALUE)? else {
            return Ok(false);
        };
        let Some(command) = query_string_value(&run_key, entry_name)? else {
            return Ok(false);
        };
        if command.trim().is_empty() {
            return Ok(false);
        }
        if let Some(approved_key) = open_key(paths.approved_subkey, KEY_QUERY_VALUE)? {
            if let Some(flags) = query_binary_value(&approved_key, entry_name)? {
                if is_startup_approved_disabled(&flags) {
                    return Ok(false);
                }
            }
        }
        Ok(true)
    }

    pub(super) fn set_enabled_at(
        paths: &RegistryPaths<'_>,
        entry_name: &str,
        exe_path: &Path,
        enabled: bool,
    ) -> Result<bool, String> {
        if enabled {
            let command = format_windows_command(exe_path)?;
            let run_key = create_key(paths.run_subkey, KEY_SET_VALUE)?;
            let wide_name = to_wide(entry_name);
            let wide_value = to_wide(&command);
            let status = unsafe {
                RegSetValueExW(
                    run_key.0,
                    wide_name.as_ptr(),
                    0,
                    REG_SZ,
                    wide_value.as_ptr().cast(),
                    (wide_value.len() * 2) as u32,
                )
            };
            if status != ERROR_SUCCESS {
                return Err(win32_error("无法写入开机自启注册表项", status));
            }
            // Clear any prior disabled override from Windows Task Manager / Startup settings.
            let _ = delete_optional_value(paths.approved_subkey, entry_name);
        } else {
            delete_optional_value(paths.run_subkey, entry_name)?;
            let _ = delete_optional_value(paths.approved_subkey, entry_name);
        }
        is_enabled_at(paths, entry_name)
    }

    pub(super) fn is_enabled() -> Result<bool, String> {
        is_enabled_at(&DEFAULT_PATHS, ENTRY_NAME)
    }

    pub(super) fn set_enabled(exe_path: &Path, enabled: bool) -> Result<bool, String> {
        set_enabled_at(&DEFAULT_PATHS, ENTRY_NAME, exe_path, enabled)
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use std::{
        fs,
        path::{Path, PathBuf},
    };

    const LABEL: &str = "dev.esaygit.desktop";

    fn plist_path() -> Result<PathBuf, String> {
        let home = std::env::var_os("HOME").ok_or_else(|| "无法定位当前用户主目录。".to_owned())?;
        Ok(PathBuf::from(home)
            .join("Library")
            .join("LaunchAgents")
            .join(format!("{LABEL}.plist")))
    }

    fn xml_escape(input: &str) -> String {
        input
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('"', "&quot;")
            .replace('\'', "&apos;")
    }

    pub(super) fn is_enabled() -> Result<bool, String> {
        Ok(plist_path()?.is_file())
    }

    pub(super) fn set_enabled(exe_path: &Path, enabled: bool) -> Result<bool, String> {
        let path = plist_path()?;
        if enabled {
            let exe = exe_path
                .to_str()
                .ok_or_else(|| "当前程序路径包含无法处理的字符。".to_owned())?;
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent)
                    .map_err(|error| format!("无法创建启动项目录：{error}"))?;
            }
            let content = format!(
                "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n\
<plist version=\"1.0\">\n\
<dict>\n\
  <key>Label</key>\n\
  <string>{LABEL}</string>\n\
  <key>ProgramArguments</key>\n\
  <array>\n\
    <string>{}</string>\n\
  </array>\n\
  <key>RunAtLoad</key>\n\
  <true/>\n\
</dict>\n\
</plist>\n",
                xml_escape(exe)
            );
            fs::write(&path, content).map_err(|error| format!("无法写入开机自启配置：{error}"))?;
        } else if let Err(error) = fs::remove_file(&path) {
            if error.kind() != std::io::ErrorKind::NotFound {
                return Err(format!("无法移除开机自启配置：{error}"));
            }
        }
        is_enabled()
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
mod platform {
    use std::{
        fs,
        path::{Path, PathBuf},
    };

    fn desktop_entry_path() -> Result<PathBuf, String> {
        let base = if let Some(xdg) = std::env::var_os("XDG_CONFIG_HOME").filter(|v| !v.is_empty())
        {
            PathBuf::from(xdg)
        } else {
            let home =
                std::env::var_os("HOME").ok_or_else(|| "无法定位当前用户主目录。".to_owned())?;
            PathBuf::from(home).join(".config")
        };
        Ok(base.join("autostart").join("easygit.desktop"))
    }

    fn escape_exec(exe: &str) -> String {
        let mut out = String::with_capacity(exe.len() + 2);
        out.push('"');
        for ch in exe.chars() {
            if matches!(ch, '"' | '`' | '$' | '\\') {
                out.push('\\');
            }
            out.push(ch);
        }
        out.push('"');
        out
    }

    pub(super) fn is_enabled() -> Result<bool, String> {
        Ok(desktop_entry_path()?.is_file())
    }

    pub(super) fn set_enabled(exe_path: &Path, enabled: bool) -> Result<bool, String> {
        let path = desktop_entry_path()?;
        if enabled {
            let exe = exe_path
                .to_str()
                .ok_or_else(|| "当前程序路径包含无法处理的字符。".to_owned())?;
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent)
                    .map_err(|error| format!("无法创建启动项目录：{error}"))?;
            }
            let content = format!(
                "[Desktop Entry]\nType=Application\nName=easygit\nExec={}\nX-GNOME-Autostart-enabled=true\n",
                escape_exec(exe)
            );
            fs::write(&path, content).map_err(|error| format!("无法写入开机自启配置：{error}"))?;
        } else if let Err(error) = fs::remove_file(&path) {
            if error.kind() != std::io::ErrorKind::NotFound {
                return Err(format!("无法移除开机自启配置：{error}"));
            }
        }
        is_enabled()
    }
}

#[cfg(not(any(windows, unix)))]
mod platform {
    use std::path::Path;

    pub(super) fn is_enabled() -> Result<bool, String> {
        Err("当前平台暂不支持开机自启。".to_owned())
    }

    pub(super) fn set_enabled(_exe_path: &Path, _enabled: bool) -> Result<bool, String> {
        Err("当前平台暂不支持开机自启。".to_owned())
    }
}

fn with_lock<T>(task: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    let _guard = AUTOSTART_LOCK
        .lock()
        .map_err(|_| "开机自启状态锁不可用。".to_owned())?;
    task()
}

#[tauri::command]
pub async fn get_autostart_enabled() -> Result<bool, String> {
    crate::blocking(|| with_lock(platform::is_enabled)).await
}

#[tauri::command]
pub async fn set_autostart_enabled(enabled: bool) -> Result<bool, String> {
    crate::blocking(move || {
        with_lock(|| {
            let exe = current_exe_path()?;
            platform::set_enabled(&exe, enabled)
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_windows_command_and_rejects_invalid_paths() {
        let exe = Path::new(r"C:\Program Files\easygit\easygit.exe");
        #[cfg(windows)]
        {
            assert_eq!(
                format_windows_command(exe).unwrap(),
                r#""C:\Program Files\easygit\easygit.exe""#
            );
            assert_eq!(
                format_windows_command(Path::new(r"\\?\C:\Tools\easygit.exe")).unwrap(),
                r#""C:\Tools\easygit.exe""#
            );
            assert_eq!(
                format_windows_command(Path::new(r"\\?\UNC\server\share\easygit.exe")).unwrap(),
                r#""\\server\share\easygit.exe""#
            );
        }
        assert!(format_windows_command(Path::new("relative/easygit.exe")).is_err());
        assert!(format_windows_command(Path::new(r#"C:\bad"path\easygit.exe"#)).is_err());
    }

    #[test]
    fn detects_startup_approved_disabled_flags() {
        assert!(!is_startup_approved_disabled(&[]));
        assert!(!is_startup_approved_disabled(&[
            0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
        ]));
        assert!(!is_startup_approved_disabled(&[
            0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
        ]));
        assert!(is_startup_approved_disabled(&[
            0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
        ]));
        assert!(is_startup_approved_disabled(&[0x01, 0, 0, 0]));
    }

    #[cfg(windows)]
    #[test]
    fn windows_registry_roundtrip_and_startup_approved_override() {
        use std::sync::atomic::{AtomicU64, Ordering};
        use windows_sys::Win32::{
            Foundation::ERROR_SUCCESS,
            System::Registry::{
                RegCloseKey, RegCreateKeyExW, RegDeleteTreeW, RegSetValueExW, HKEY,
                HKEY_CURRENT_USER, KEY_SET_VALUE, REG_BINARY, REG_OPTION_NON_VOLATILE,
            },
        };

        static SEQ: AtomicU64 = AtomicU64::new(1);
        let root = format!(
            r"Software\easygit-test-autostart-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        );
        struct Cleanup(String);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let wide = platform::to_wide(&self.0);
                unsafe {
                    RegDeleteTreeW(HKEY_CURRENT_USER, wide.as_ptr());
                }
            }
        }
        let _cleanup = Cleanup(root.clone());

        let run_subkey = format!(r"{root}\Run");
        let approved_subkey = format!(r"{root}\StartupApproved\Run");
        let paths = platform::RegistryPaths {
            run_subkey: &run_subkey,
            approved_subkey: &approved_subkey,
        };
        let exe = Path::new(r"C:\Users\tester\AppData\Local\easygit\easygit.exe");

        assert!(!platform::is_enabled_at(&paths, ENTRY_NAME).unwrap());
        assert!(platform::set_enabled_at(&paths, ENTRY_NAME, exe, true).unwrap());
        assert!(platform::is_enabled_at(&paths, ENTRY_NAME).unwrap());

        // Simulate user disabling the startup entry in Windows Task Manager.
        let wide_approved = platform::to_wide(&approved_subkey);
        let mut handle: HKEY = std::ptr::null_mut();
        let status = unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                wide_approved.as_ptr(),
                0,
                std::ptr::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_SET_VALUE,
                std::ptr::null(),
                &mut handle,
                std::ptr::null_mut(),
            )
        };
        assert_eq!(status, ERROR_SUCCESS);
        let wide_name = platform::to_wide(ENTRY_NAME);
        let disabled_flag: [u8; 12] = [0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        let status = unsafe {
            RegSetValueExW(
                handle,
                wide_name.as_ptr(),
                0,
                REG_BINARY,
                disabled_flag.as_ptr(),
                disabled_flag.len() as u32,
            )
        };
        unsafe {
            RegCloseKey(handle);
        }
        assert_eq!(status, ERROR_SUCCESS);

        assert!(!platform::is_enabled_at(&paths, ENTRY_NAME).unwrap());

        // Re-enabling clears the Task Manager disabled flag and restores enabled state.
        assert!(platform::set_enabled_at(&paths, ENTRY_NAME, exe, true).unwrap());
        assert!(platform::is_enabled_at(&paths, ENTRY_NAME).unwrap());

        // Disabling removes the Run entry and is idempotent when called again.
        assert!(!platform::set_enabled_at(&paths, ENTRY_NAME, exe, false).unwrap());
        assert!(!platform::is_enabled_at(&paths, ENTRY_NAME).unwrap());
        assert!(!platform::set_enabled_at(&paths, ENTRY_NAME, exe, false).unwrap());
    }
}
