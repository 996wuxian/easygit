use serde::Serialize;
use std::{
    fs,
    io::Read,
    path::Path,
    process::{Command, Stdio},
};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectScripts {
    pub package_found: bool,
    pub manifest_file: String,
    pub manager: String,
    pub scripts: Vec<ProjectScript>,
}

#[derive(Debug, Serialize)]
pub struct ProjectScript {
    pub name: String,
    pub command: String,
}

const FLUTTER_SCRIPTS: &[(&str, &[&str])] = &[
    ("run", &["run"]),
    ("run:release", &["run", "--release"]),
    ("devices", &["devices"]),
    ("build:apk", &["build", "apk", "--release"]),
    ("pub:get", &["pub", "get"]),
    ("clean", &["clean"]),
    ("test", &["test"]),
];

fn read_limited_file(path: &Path, label: &str) -> Result<Option<Vec<u8>>, String> {
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("无法读取 {label}：{error}")),
    };
    let mut bytes = Vec::new();
    file.take(1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    if bytes.len() > 1024 * 1024 {
        return Err(format!("{label} 超过 1 MB，无法读取脚本。"));
    }
    Ok(Some(bytes))
}

fn is_flutter_pubspec(content: &str) -> bool {
    for raw_line in content.lines() {
        let without_comment = raw_line.split('#').next().unwrap_or_default();
        let trimmed_end = without_comment.trim_end();
        if trimmed_end.is_empty() {
            continue;
        }
        if !trimmed_end.starts_with([' ', '\t'])
            && trimmed_end
                .strip_prefix("flutter:")
                .is_some_and(|rest| rest.trim().is_empty())
        {
            return true;
        }
        let trimmed = trimmed_end.trim_start();
        if let Some(rest) = trimmed.strip_prefix("sdk:") {
            let value = rest.trim().trim_matches(|c| c == '\'' || c == '"');
            if value == "flutter" {
                return true;
            }
        }
    }
    false
}

fn read_flutter_scripts(root: &Path) -> Result<Option<ProjectScripts>, String> {
    let Some(bytes) = read_limited_file(&root.join("pubspec.yaml"), "pubspec.yaml")? else {
        return Ok(None);
    };
    let stripped = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes);
    let content = std::str::from_utf8(stripped)
        .map_err(|_| "pubspec.yaml 不是有效的 UTF-8 文本。".to_owned())?;
    if !is_flutter_pubspec(content) {
        return Ok(None);
    }
    let has_android = root.join("android").is_dir();
    let scripts = FLUTTER_SCRIPTS
        .iter()
        .filter(|(name, _)| *name != "build:apk" || has_android)
        .map(|(name, args)| ProjectScript {
            name: (*name).into(),
            command: format!("flutter {}", args.join(" ")),
        })
        .collect();
    Ok(Some(ProjectScripts {
        package_found: true,
        manifest_file: "pubspec.yaml".into(),
        manager: "flutter".into(),
        scripts,
    }))
}

fn read_at(root: &Path) -> Result<ProjectScripts, String> {
    let mut info = ProjectScripts {
        package_found: false,
        manifest_file: String::new(),
        manager: "npm".into(),
        scripts: vec![],
    };
    let Some(bytes) = read_limited_file(&root.join("package.json"), "package.json")? else {
        return Ok(read_flutter_scripts(root)?.unwrap_or(info));
    };
    let manifest: serde_json::Value =
        serde_json::from_slice(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes))
            .map_err(|error| format!("package.json 格式错误：{error}"))?;
    if !manifest.is_object() {
        return Err("package.json 必须是一个 JSON 对象。".into());
    }
    info.package_found = true;
    info.manifest_file = "package.json".into();
    if let Some(declared) = manifest
        .get("packageManager")
        .and_then(|value| value.as_str())
    {
        let name = declared.split('@').next().unwrap_or_default();
        if !matches!(name, "npm" | "pnpm" | "yarn" | "bun") {
            return Err(format!("暂不支持 packageManager：{declared}"));
        }
        info.manager = name.into();
    } else {
        for (lock, manager) in [
            ("pnpm-lock.yaml", "pnpm"),
            ("yarn.lock", "yarn"),
            ("bun.lock", "bun"),
            ("bun.lockb", "bun"),
            ("package-lock.json", "npm"),
            ("npm-shrinkwrap.json", "npm"),
        ] {
            if root.join(lock).is_file() {
                info.manager = manager.into();
                break;
            }
        }
    }
    if let Some(scripts) = manifest.get("scripts").filter(|value| !value.is_null()) {
        let scripts = scripts
            .as_object()
            .ok_or("package.json 的 scripts 必须是一个对象。")?;
        for (name, value) in scripts {
            let command = value
                .as_str()
                .ok_or_else(|| format!("脚本 {name} 的命令必须是字符串。"))?;
            if !name.is_empty() && !command.trim().is_empty() {
                info.scripts.push(ProjectScript {
                    name: name.clone(),
                    command: command.into(),
                });
            }
        }
    }
    info.scripts.sort_by_key(|script| {
        (
            match script.name.as_str() {
                "dev" => 0,
                "start" => 1,
                "serve" => 2,
                _ => 3,
            },
            script.name.clone(),
        )
    });
    Ok(info)
}

pub fn read_scripts(path: &str) -> Result<ProjectScripts, String> {
    read_at(&crate::git::repository_root(path)?)
}

// Script names become arguments to a package-manager shim, never shell code.
// Restrict names to portable npm-style identifiers to also protect cmd shims.
fn validate_script_name(name: &str) -> Result<(), String> {
    if name.is_empty()
        || name.starts_with('-')
        || !name
            .chars()
            .all(|character| character.is_alphanumeric() || ":._/@-".contains(character))
    {
        return Err("脚本名包含终端不支持的特殊字符，请使用字母、数字或 : . _ / @ -。".into());
    }
    Ok(())
}

#[derive(Debug, PartialEq, Eq)]
struct LaunchSpec {
    manager: String,
    args: Vec<String>,
    display: String,
}

fn resolve_launch_spec(manager: &str, name: &str) -> Result<LaunchSpec, String> {
    if manager == "flutter" {
        let (_, args) = FLUTTER_SCRIPTS
            .iter()
            .find(|(script_name, _)| *script_name == name)
            .ok_or("不支持的 Flutter 脚本。")?;
        let args: Vec<String> = args.iter().map(|arg| (*arg).to_owned()).collect();
        let display = format!("flutter {}", args.join(" "));
        Ok(LaunchSpec {
            manager: "flutter".into(),
            args,
            display,
        })
    } else {
        Ok(LaunchSpec {
            manager: manager.into(),
            args: vec!["run".into(), name.into()],
            display: format!("{manager} run {name}"),
        })
    }
}

fn validate_run(
    root: &Path,
    name: &str,
    expected_command: &str,
    expected_manager: &str,
) -> Result<LaunchSpec, String> {
    validate_script_name(name)?;
    let info = read_at(root)?;
    let script = info
        .scripts
        .iter()
        .find(|script| script.name == name)
        .ok_or("此脚本已被移除，请刷新脚本列表。")?;
    if script.command != expected_command || info.manager != expected_manager {
        return Err("脚本或包管理器已变化，请刷新脚本列表后重试。".into());
    }
    resolve_launch_spec(&info.manager, name)
}

#[cfg(windows)]
const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
#[cfg(windows)]
const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
#[cfg(windows)]
const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;

#[cfg(windows)]
fn display_directory(root: &Path) -> String {
    let raw = root.to_string_lossy();
    if let Some(unc) = raw.strip_prefix("\\\\?\\UNC\\") {
        format!("\\\\{unc}")
    } else {
        raw.strip_prefix("\\\\?\\").unwrap_or(&raw).to_owned()
    }
}

#[cfg(windows)]
fn powershell_executable() -> String {
    std::env::var_os("SystemRoot")
        .map(|root| {
            std::path::PathBuf::from(root).join("System32\\WindowsPowerShell\\v1.0\\powershell.exe")
        })
        .filter(|path| path.is_file())
        .map(|path| path.to_string_lossy().into_owned())
        .unwrap_or_else(|| "powershell.exe".to_owned())
}

#[cfg(windows)]
fn powershell_script(root: &Path, spec: &LaunchSpec) -> String {
    let directory = display_directory(root);
    let executable = match spec.manager.as_str() {
        "bun" => "bun.exe".to_owned(),
        "flutter" => "flutter.bat".to_owned(),
        manager => format!("{manager}.cmd"),
    };
    let quote = |value: &str| format!("'{}'", value.replace('\'', "''"));
    let quoted_args = spec
        .args
        .iter()
        .map(|arg| quote(arg))
        .collect::<Vec<_>>()
        .join(" ");
    format!("$ErrorActionPreference = 'Stop'; try {{ Set-Location -LiteralPath {}; Write-Host {}; & {} {}; if ($LASTEXITCODE -ne 0) {{ Write-Host ('Script exited with code ' + $LASTEXITCODE) -ForegroundColor Red }} }} catch {{ Write-Host $_.Exception.Message -ForegroundColor Red }}", quote(&directory), quote(&spec.display), quote(&executable), quoted_args)
}

#[cfg(windows)]
fn encoded_powershell_args(script: &str, keep_open: bool) -> String {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let bytes: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    let encoded = STANDARD.encode(bytes);
    if keep_open {
        format!("-NoLogo -NoProfile -NoExit -EncodedCommand {encoded}")
    } else {
        format!("-NoLogo -NoProfile -EncodedCommand {encoded}")
    }
}

#[cfg(windows)]
fn terminal_command_with_flags(root: &Path, spec: &LaunchSpec, flags: u32) -> Command {
    use std::os::windows::process::CommandExt;
    let mut command = Command::new(powershell_executable());
    command
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NoExit",
            "-Command",
            &powershell_script(root, spec),
        ])
        .current_dir(root)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(flags);
    command
}

#[cfg(windows)]
fn terminal_command(root: &Path, spec: &LaunchSpec) -> Command {
    terminal_command_with_flags(
        root,
        spec,
        CREATE_NEW_CONSOLE | CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB,
    )
}

#[cfg(windows)]
fn launch_via_desktop_shell(
    executable: &str,
    arguments: &str,
    directory: &str,
    show_cmd: i32,
) -> Result<(), String> {
    use windows::{
        core::{Interface, BSTR},
        Win32::{
            Foundation::RPC_E_CHANGED_MODE,
            System::{
                Com::{
                    CoCreateInstance, CoInitializeEx, CoUninitialize, IDispatch, IServiceProvider,
                    CLSCTX_LOCAL_SERVER, COINIT_APARTMENTTHREADED,
                },
                Variant::VARIANT,
            },
            UI::Shell::{
                IShellBrowser, IShellDispatch2, IShellFolderViewDual, IShellWindows,
                SID_STopLevelBrowser, ShellWindows, SVGIO_BACKGROUND, SWC_DESKTOP,
                SWFO_NEEDDISPATCH,
            },
        },
    };

    struct ComGuard(bool);
    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    // Ask explorer.exe's desktop shell view to launch the terminal so the child
    // is parented by explorer.exe and does not inherit easygit's process tree or Job Object.
    let init = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
    let should_uninit = if init.is_ok() {
        true
    } else if init == RPC_E_CHANGED_MODE {
        false
    } else {
        return Err(format!("无法初始化 Windows Shell COM：{init:?}"));
    };
    let _com_guard = ComGuard(should_uninit);

    unsafe {
        let shell_windows: IShellWindows =
            CoCreateInstance(&ShellWindows, None, CLSCTX_LOCAL_SERVER)
                .map_err(|error| error.to_string())?;
        let mut hwnd = 0i32;
        let empty = VARIANT::default();
        let desktop = shell_windows
            .FindWindowSW(&empty, &empty, SWC_DESKTOP, &mut hwnd, SWFO_NEEDDISPATCH)
            .map_err(|error| error.to_string())?;
        let service_provider: IServiceProvider =
            desktop.cast().map_err(|error| error.to_string())?;
        let shell_browser: IShellBrowser = service_provider
            .QueryService(&SID_STopLevelBrowser)
            .map_err(|error| error.to_string())?;
        let shell_view = shell_browser
            .QueryActiveShellView()
            .map_err(|error| error.to_string())?;
        let background: IDispatch = shell_view
            .GetItemObject(SVGIO_BACKGROUND)
            .map_err(|error| error.to_string())?;
        let folder_view: IShellFolderViewDual =
            background.cast().map_err(|error| error.to_string())?;
        let app_dispatch = folder_view
            .Application()
            .map_err(|error| error.to_string())?;
        let shell_dispatch: IShellDispatch2 =
            app_dispatch.cast().map_err(|error| error.to_string())?;
        shell_dispatch
            .ShellExecute(
                &BSTR::from(executable),
                &VARIANT::from(arguments),
                &VARIANT::from(directory),
                &VARIANT::from("open"),
                &VARIANT::from(show_cmd),
            )
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[cfg(not(windows))]
fn shell_script(root: &Path, spec: &LaunchSpec) -> String {
    let quote = |value: &str| format!("'{}'", value.replace('\'', "'\\''"));
    let quoted_args = spec
        .args
        .iter()
        .map(|arg| quote(arg))
        .collect::<Vec<_>>()
        .join(" ");
    format!(
        "cd -- {} && {} {}; exec \"${{SHELL:-/bin/sh}}\"",
        quote(&root.to_string_lossy()),
        quote(&spec.manager),
        quoted_args
    )
}

fn launch_terminal(root: &Path, spec: &LaunchSpec) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
        let script = powershell_script(root, spec);
        let args = encoded_powershell_args(&script, true);
        let directory = display_directory(root);
        let executable = powershell_executable();
        if launch_via_desktop_shell(&executable, &args, &directory, SW_SHOWNORMAL.0).is_ok() {
            return Ok(());
        }
        match terminal_command(root, spec).spawn() {
            Ok(_) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => {
                // Fall back when the current Job Object forbids CREATE_BREAKAWAY_FROM_JOB
                // and no desktop Explorer shell is available.
                terminal_command_with_flags(
                    root,
                    spec,
                    CREATE_NEW_CONSOLE | CREATE_NEW_PROCESS_GROUP,
                )
                .spawn()
                .map(|_| ())
                .map_err(|fallback| format!("无法打开 PowerShell 终端：{fallback}"))
            }
            Err(error) => Err(format!("无法打开 PowerShell 终端：{error}")),
        }
    }
    #[cfg(target_os = "macos")]
    {
        let script = shell_script(root, spec);
        let escaped = script.replace('\\', "\\\\").replace('"', "\\\"");
        let command =
            format!("tell application \"Terminal\"\nactivate\ndo script \"{escaped}\"\nend tell");
        Command::new("osascript")
            .args(["-e", &command])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("无法打开终端：{error}"))
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let script = shell_script(root, spec);
        for terminal in ["x-terminal-emulator", "gnome-terminal", "konsole", "xterm"] {
            let mut command = Command::new(terminal);
            if terminal == "gnome-terminal" {
                command.arg("--");
            } else {
                command.arg("-e");
            }
            match command
                .args(["sh", "-c", &script])
                .current_dir(root)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
            {
                Ok(_) => return Ok(()),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Err(error) => return Err(format!("无法打开终端：{error}")),
            }
        }
        Err("未找到终端，请安装系统终端后重试。".into())
    }
}

pub fn run_script(
    path: &str,
    name: &str,
    expected_command: &str,
    expected_manager: &str,
) -> Result<(), String> {
    let root = crate::git::repository_root(path)?;
    let spec = validate_run(&root, name, expected_command, expected_manager)?;
    launch_terminal(&root, &spec)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest(root: &Path, value: serde_json::Value) {
        fs::write(
            root.join("package.json"),
            serde_json::to_vec(&value).unwrap(),
        )
        .unwrap();
    }

    #[test]
    fn lists_real_scripts_and_prefers_declared_manager() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        fs::write(root.join("yarn.lock"), "").unwrap();
        manifest(
            root,
            serde_json::json!({"packageManager": "pnpm@10.2.0", "scripts": {"test": "vitest run", "dev": "vite", "start": "node app.js", "empty": " "}}),
        );
        let info = read_at(root).unwrap();
        assert!(info.package_found);
        assert_eq!(info.manifest_file, "package.json");
        assert_eq!(info.manager, "pnpm");
        assert_eq!(
            info.scripts
                .iter()
                .map(|script| script.name.as_str())
                .collect::<Vec<_>>(),
            ["dev", "start", "test"]
        );
        assert_eq!(info.scripts[0].command, "vite");
    }

    #[test]
    fn detects_all_supported_lockfiles_and_npm_fallback() {
        for (lock, expected) in [
            ("pnpm-lock.yaml", "pnpm"),
            ("yarn.lock", "yarn"),
            ("bun.lock", "bun"),
            ("bun.lockb", "bun"),
            ("package-lock.json", "npm"),
            ("npm-shrinkwrap.json", "npm"),
            ("none", "npm"),
        ] {
            let directory = tempfile::tempdir().unwrap();
            manifest(
                directory.path(),
                serde_json::json!({"scripts": {"dev": "vite"}}),
            );
            fs::write(directory.path().join(lock), "").unwrap();
            assert_eq!(read_at(directory.path()).unwrap().manager, expected);
        }
    }

    #[test]
    fn handles_missing_empty_invalid_and_bom_manifests() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        assert!(!read_at(root).unwrap().package_found);
        manifest(root, serde_json::json!({"scripts": {}}));
        assert!(read_at(root).unwrap().scripts.is_empty());
        fs::write(
            root.join("package.json"),
            b"\xef\xbb\xbf{\"scripts\":{\"dev\":\"vite\"}}",
        )
        .unwrap();
        assert_eq!(read_at(root).unwrap().scripts.len(), 1);
        fs::write(root.join("package.json"), "{broken").unwrap();
        assert!(read_at(root).unwrap_err().contains("格式错误"));
        manifest(root, serde_json::json!({"scripts": {"dev": 1}}));
        assert!(read_at(root).is_err());
        manifest(root, serde_json::json!({"packageManager": "unknown@1"}));
        assert!(read_at(root).is_err());
    }

    #[test]
    fn refuses_stale_removed_and_shell_special_script_names() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        manifest(
            root,
            serde_json::json!({"scripts": {"dev": "vite", "tauri:dev": "tauri dev"}}),
        );
        assert_eq!(
            validate_run(root, "tauri:dev", "tauri dev", "npm")
                .unwrap()
                .manager,
            "npm"
        );
        assert!(validate_run(root, "dev", "old command", "npm").is_err());
        assert!(validate_run(root, "dev", "vite", "pnpm").is_err());
        assert!(validate_run(root, "deleted", "vite", "npm").is_err());
        for name in [
            "dev;whoami",
            "dev&whoami",
            "$(whoami)",
            "dev\nwhoami",
            "--script-shell=evil",
            "dev'",
            "dev%PATH%",
        ] {
            assert!(validate_script_name(name).is_err(), "{name}");
        }
        assert!(validate_script_name("开发:本地").is_ok());
    }

    #[test]
    fn detects_flutter_pubspec_and_skips_plain_dart_packages() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        fs::write(
            root.join("pubspec.yaml"),
            "name: dart_cli\nenvironment:\n  sdk: ^3.11.0\n",
        )
        .unwrap();
        assert!(!read_at(root).unwrap().package_found);

        fs::write(
            root.join("pubspec.yaml"),
            "\u{feff}name: demo\ndependencies:\n  flutter:\n    sdk: flutter\n",
        )
        .unwrap();
        let without_android = read_at(root).unwrap();
        assert!(without_android.package_found);
        assert_eq!(without_android.manifest_file, "pubspec.yaml");
        assert_eq!(without_android.manager, "flutter");
        assert!(!without_android
            .scripts
            .iter()
            .any(|script| script.name == "build:apk"));

        fs::create_dir(root.join("android")).unwrap();
        let with_android = read_at(root).unwrap();
        assert_eq!(
            with_android
                .scripts
                .iter()
                .map(|script| script.name.as_str())
                .collect::<Vec<_>>(),
            [
                "run",
                "run:release",
                "devices",
                "build:apk",
                "pub:get",
                "clean",
                "test"
            ]
        );
        assert_eq!(with_android.scripts[0].command, "flutter run");
        assert_eq!(with_android.scripts[1].command, "flutter run --release");

        let spec = validate_run(root, "run:release", "flutter run --release", "flutter").unwrap();
        assert_eq!(spec.manager, "flutter");
        assert_eq!(spec.args, vec!["run", "--release"]);
        assert_eq!(spec.display, "flutter run --release");
        assert!(validate_run(root, "run:release", "flutter run", "flutter").is_err());
        assert!(validate_run(root, "unknown", "flutter unknown", "flutter").is_err());

        // package.json takes priority when both manifests exist.
        manifest(root, serde_json::json!({"scripts": {"dev": "vite"}}));
        let both = read_at(root).unwrap();
        assert_eq!(both.manifest_file, "package.json");
        assert_eq!(both.manager, "npm");

        // Invalid UTF-8 pubspec.yaml reports an error when package.json is absent.
        fs::remove_file(root.join("package.json")).unwrap();
        fs::write(root.join("pubspec.yaml"), [0xff, 0xfe]).unwrap();
        assert!(read_at(root).unwrap_err().contains("UTF-8"));
    }

    #[cfg(windows)]
    #[test]
    fn powershell_uses_literal_directory_and_keeps_terminal_open() {
        let root = Path::new("C:\\work\\project's & demo");
        let spec = resolve_launch_spec("pnpm", "tauri:dev").unwrap();
        let command = terminal_command(root, &spec);
        let args = command
            .get_args()
            .map(|value| value.to_string_lossy().into_owned())
            .collect::<Vec<_>>();
        assert!(args.iter().any(|value| value == "-NoExit"));
        assert!(args
            .last()
            .unwrap()
            .contains("Set-Location -LiteralPath 'C:\\work\\project''s & demo'"));
        assert!(args
            .last()
            .unwrap()
            .contains("& 'pnpm.cmd' 'run' 'tauri:dev'"));
        assert_eq!(command.get_current_dir(), Some(root));
        let bun_spec = resolve_launch_spec("bun", "dev").unwrap();
        assert!(
            powershell_script(Path::new("\\\\?\\UNC\\server\\share"), &bun_spec)
                .contains("'\\\\server\\share'")
        );
        let flutter_spec = resolve_launch_spec("flutter", "run:release").unwrap();
        let flutter_ps = powershell_script(root, &flutter_spec);
        assert!(flutter_ps.contains("Write-Host 'flutter run --release'"));
        assert!(flutter_ps.contains("& 'flutter.bat' 'run' '--release'"));
    }

    #[cfg(windows)]
    #[test]
    fn npm_script_actually_runs_in_the_project_directory() {
        use std::os::windows::process::CommandExt;
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("project's & demo");
        fs::create_dir(&root).unwrap();
        manifest(
            &root,
            serde_json::json!({"name": "easygit-script-test", "version": "1.0.0", "scripts": {"verify:cwd": "node -e \"require('fs').writeFileSync('script-ran.txt', process.cwd())\""}}),
        );
        let spec = resolve_launch_spec("npm", "verify:cwd").unwrap();
        let mut command = Command::new("powershell.exe");
        command
            .args([
                "-NoLogo",
                "-NoProfile",
                "-Command",
                &powershell_script(&root, &spec),
            ])
            .env("npm_config_update_notifier", "false")
            .creation_flags(0x08000000);
        let result =
            crate::process::output_with_timeout(&mut command, std::time::Duration::from_secs(30))
                .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        let actual = fs::read_to_string(root.join("script-ran.txt")).unwrap_or_else(|error| {
            panic!(
                "{error}\n{}\n{}",
                String::from_utf8_lossy(&result.stdout),
                String::from_utf8_lossy(&result.stderr)
            )
        });
        assert_eq!(
            Path::new(&actual).canonicalize().unwrap(),
            root.canonicalize().unwrap()
        );
    }

    #[cfg(windows)]
    #[test]
    fn encoded_powershell_args_roundtrip_unicode_and_special_characters() {
        use base64::{engine::general_purpose::STANDARD, Engine};
        let spec = resolve_launch_spec("pnpm", "dev:local").unwrap();
        let script = powershell_script(Path::new("C:\\项目\\O'Brien & demo"), &spec);
        let args = encoded_powershell_args(&script, true);
        let encoded = args
            .strip_prefix("-NoLogo -NoProfile -NoExit -EncodedCommand ")
            .unwrap();
        let bytes = STANDARD.decode(encoded).unwrap();
        let (pairs, remainder) = bytes.as_chunks::<2>();
        assert!(remainder.is_empty());
        let units: Vec<u16> = pairs.iter().copied().map(u16::from_le_bytes).collect();
        assert_eq!(String::from_utf16(&units).unwrap(), script);
    }

    #[cfg(windows)]
    #[test]
    fn desktop_shell_launcher_detaches_from_strict_kill_on_close_job() {
        // Fixture mode executed inside a strict KILL_ON_JOB_CLOSE Job Object.
        if let Ok(marker) = std::env::var("EASYGIT_DETACH_TEST_MARKER") {
            let directory = std::env::var("EASYGIT_DETACH_TEST_DIR").unwrap();
            let escaped = marker.replace('\'', "''");
            let script = format!(
                "Start-Sleep -Milliseconds 2000; [System.IO.File]::WriteAllText('{escaped}', 'survived')"
            );
            let args = encoded_powershell_args(&script, false);
            if launch_via_desktop_shell(&powershell_executable(), &args, &directory, 0).is_err() {
                fs::write(format!("{marker}.unsupported"), "unsupported").unwrap();
                return;
            }
            fs::write(format!("{marker}.launched"), "launched").unwrap();
            // Stay alive until the parent closes the strict Job Object.
            std::thread::sleep(std::time::Duration::from_secs(20));
            return;
        }

        let directory = tempfile::tempdir().unwrap();
        let marker = directory.path().join("detached-survived.txt");
        let launched = Path::new(&format!("{}.launched", marker.display())).to_path_buf();
        let unsupported = Path::new(&format!("{}.unsupported", marker.display())).to_path_buf();
        let mut parent = Command::new(std::env::current_exe().unwrap());
        parent
            .args([
                "--exact",
                "project::tests::desktop_shell_launcher_detaches_from_strict_kill_on_close_job",
                "--nocapture",
            ])
            .env("EASYGIT_DETACH_TEST_MARKER", &marker)
            .env(
                "EASYGIT_DETACH_TEST_DIR",
                display_directory(directory.path()),
            )
            .stdin(Stdio::null());
        {
            use std::os::windows::process::CommandExt;
            parent.creation_flags(0x0800_0000);
        }
        // output_with_timeout assigns the child to a strict KILL_ON_JOB_CLOSE Job Object
        // (without BREAKAWAY_OK) and terminates the Job when the timeout expires.
        let outcome = crate::process::output_with_timeout(
            &mut parent,
            std::time::Duration::from_millis(1200),
        );
        if unsupported.exists() {
            // Headless environment (e.g. CI without an Explorer desktop shell).
            return;
        }
        let error = outcome.unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::TimedOut);
        assert!(
            launched.exists(),
            "parent fixture must finish launching via Explorer before Job termination"
        );
        assert!(
            !marker.exists(),
            "detached process should still be sleeping when the parent Job is terminated"
        );

        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(8);
        while !marker.exists() && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        assert_eq!(
            fs::read_to_string(&marker).unwrap_or_default(),
            "survived",
            "terminal launched via desktop shell must survive parent Job termination"
        );
    }
}
