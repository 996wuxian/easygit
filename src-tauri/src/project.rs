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
#[serde(rename_all = "camelCase")]
pub struct ProjectScript {
    pub name: String,
    pub command: String,
}

#[derive(Clone, Copy)]
enum FlutterScriptKind {
    Run { release: bool },
    Attach,
    Devices,
    WifiConnect,
    WifiPair,
    Command(&'static [&'static str]),
}

struct FlutterScriptDef {
    name: &'static str,
    command: &'static str,
    android_only: bool,
    kind: FlutterScriptKind,
}

const FLUTTER_SCRIPTS: &[FlutterScriptDef] = &[
    FlutterScriptDef {
        name: "run",
        command: "flutter run",
        android_only: false,
        kind: FlutterScriptKind::Run { release: false },
    },
    FlutterScriptDef {
        name: "attach",
        command: "flutter attach",
        android_only: false,
        kind: FlutterScriptKind::Attach,
    },
    FlutterScriptDef {
        name: "run:release",
        command: "flutter run --release",
        android_only: false,
        kind: FlutterScriptKind::Run { release: true },
    },
    FlutterScriptDef {
        name: "wifi:connect",
        command: "adb wifi connect",
        android_only: true,
        kind: FlutterScriptKind::WifiConnect,
    },
    FlutterScriptDef {
        name: "wifi:pair",
        command: "adb wifi pair",
        android_only: true,
        kind: FlutterScriptKind::WifiPair,
    },
    FlutterScriptDef {
        name: "devices",
        command: "flutter devices",
        android_only: false,
        kind: FlutterScriptKind::Devices,
    },
    FlutterScriptDef {
        name: "build:apk",
        command: "flutter build apk --release",
        android_only: true,
        kind: FlutterScriptKind::Command(&["build", "apk", "--release"]),
    },
    FlutterScriptDef {
        name: "pub:get",
        command: "flutter pub get",
        android_only: false,
        kind: FlutterScriptKind::Command(&["pub", "get"]),
    },
    FlutterScriptDef {
        name: "clean",
        command: "flutter clean",
        android_only: false,
        kind: FlutterScriptKind::Command(&["clean"]),
    },
    FlutterScriptDef {
        name: "test",
        command: "flutter test",
        android_only: false,
        kind: FlutterScriptKind::Command(&["test"]),
    },
];

fn is_valid_android_package(value: &str) -> bool {
    if value.is_empty() || value.len() > 128 || !value.contains('.') {
        return false;
    }
    value.split('.').all(|segment| {
        let mut chars = segment.chars();
        matches!(chars.next(), Some(first) if first.is_ascii_alphabetic())
            && chars.all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
    })
}

fn parse_android_application_id(content: &str) -> Option<String> {
    let mut in_block_comment = false;
    for raw_line in content.lines() {
        let mut cleaned = String::with_capacity(raw_line.len());
        let bytes = raw_line.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            if in_block_comment {
                if i + 1 < bytes.len() && bytes[i] == b'*' && bytes[i + 1] == b'/' {
                    in_block_comment = false;
                    i += 2;
                } else {
                    i += 1;
                }
            } else if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'*' {
                in_block_comment = true;
                i += 2;
            } else if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'/' {
                break;
            } else {
                cleaned.push(bytes[i] as char);
                i += 1;
            }
        }
        let mut rest = cleaned.as_str();
        while let Some(pos) = rest.find("applicationId") {
            let before_ok = pos == 0
                || !rest.as_bytes()[pos - 1].is_ascii_alphanumeric()
                    && rest.as_bytes()[pos - 1] != b'_';
            let after = &rest[pos + "applicationId".len()..];
            let after_ok = after
                .bytes()
                .next()
                .is_some_and(|byte| byte.is_ascii_whitespace() || byte == b'=');
            if before_ok && after_ok {
                let mut trimmed = after.trim_start();
                if let Some(stripped) = trimmed.strip_prefix('=') {
                    trimmed = stripped.trim_start();
                }
                if let Some(quote) = trimmed
                    .chars()
                    .next()
                    .filter(|ch| *ch == '"' || *ch == '\'')
                {
                    let inner = &trimmed[quote.len_utf8()..];
                    if let Some(end) = inner.find(quote) {
                        let candidate = inner[..end].trim();
                        if is_valid_android_package(candidate) {
                            return Some(candidate.to_owned());
                        }
                    }
                }
            }
            rest = after;
        }
    }
    None
}

fn read_android_application_id(root: &Path) -> Option<String> {
    for relative in ["android/app/build.gradle.kts", "android/app/build.gradle"] {
        let Ok(Some(bytes)) = read_limited_file(&root.join(relative), relative) else {
            continue;
        };
        let stripped = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes);
        let Ok(content) = std::str::from_utf8(stripped) else {
            continue;
        };
        if let Some(package) = parse_android_application_id(content) {
            return Some(package);
        }
    }
    None
}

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
        .filter(|def| !def.android_only || has_android)
        .map(|def| ProjectScript {
            name: def.name.into(),
            command: def.command.into(),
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
enum LaunchKind {
    PackageManager {
        manager: String,
        name: String,
    },
    Flutter {
        args: Vec<String>,
        auto_connect_wifi: bool,
        show_adb_devices: bool,
        debug_attach_loop: bool,
        android_package: Option<String>,
    },
    AndroidWifiConnect,
    AndroidWifiPair,
}

#[derive(Debug, PartialEq, Eq)]
struct LaunchSpec {
    kind: LaunchKind,
    display: String,
}

fn resolve_launch_spec(
    root: &Path,
    manager: &str,
    name: &str,
    has_android: bool,
) -> Result<LaunchSpec, String> {
    if manager == "flutter" {
        let def = FLUTTER_SCRIPTS
            .iter()
            .find(|def| def.name == name)
            .ok_or("不支持的 Flutter 脚本。")?;
        let kind = match def.kind {
            FlutterScriptKind::Run { release } => LaunchKind::Flutter {
                args: if release {
                    vec!["run".into(), "--release".into()]
                } else {
                    vec!["run".into()]
                },
                auto_connect_wifi: has_android,
                show_adb_devices: false,
                debug_attach_loop: !release,
                android_package: if !release && has_android {
                    read_android_application_id(root)
                } else {
                    None
                },
            },
            FlutterScriptKind::Attach => LaunchKind::Flutter {
                args: vec!["attach".into()],
                auto_connect_wifi: has_android,
                show_adb_devices: false,
                debug_attach_loop: true,
                android_package: if has_android {
                    read_android_application_id(root)
                } else {
                    None
                },
            },
            FlutterScriptKind::Devices => LaunchKind::Flutter {
                args: vec!["devices".into()],
                auto_connect_wifi: has_android,
                show_adb_devices: has_android,
                debug_attach_loop: false,
                android_package: None,
            },
            FlutterScriptKind::WifiConnect => LaunchKind::AndroidWifiConnect,
            FlutterScriptKind::WifiPair => LaunchKind::AndroidWifiPair,
            FlutterScriptKind::Command(args) => LaunchKind::Flutter {
                args: args.iter().map(|arg| (*arg).to_owned()).collect(),
                auto_connect_wifi: false,
                show_adb_devices: false,
                debug_attach_loop: false,
                android_package: None,
            },
        };
        Ok(LaunchSpec {
            kind,
            display: def.command.into(),
        })
    } else {
        Ok(LaunchSpec {
            kind: LaunchKind::PackageManager {
                manager: manager.into(),
                name: name.into(),
            },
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
    resolve_launch_spec(root, &info.manager, name, root.join("android").is_dir())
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
const PS_ADB_HELPERS: &str = r#"$_R='^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$';$_OK='connected to|already connected';function _F{$c=Get-Command 'adb' -EA 0|Select -First 1;if($c){return $c.Source};foreach($d in @($env:ANDROID_HOME,$env:ANDROID_SDK_ROOT,$(if($env:LOCALAPPDATA){"$env:LOCALAPPDATA\Android\Sdk"}))){if($d){$p="$d\platform-tools\adb.exe";if([IO.File]::Exists($p)){return $p}}}};function _CP{if($env:EASYGIT_ADB_WIFI_CACHE){return $env:EASYGIT_ADB_WIFI_CACHE};if($env:LOCALAPPDATA){return "$env:LOCALAPPDATA\easygit\adb-wifi-cache.txt"};if($env:USERPROFILE){return "$env:USERPROFILE\.easygit-adb-wifi.txt"}};function _SV($t){if($t -notmatch $_R){return};$ip=$Matches[1];$p=_CP;if(!$p){return};try{$d=Split-Path $p;if($d){[IO.Directory]::CreateDirectory($d)|Out-Null};$ls=@($t);if([IO.File]::Exists($p)){foreach($x in [IO.File]::ReadAllLines($p)){$x=$x.Trim();if($x -match $_R -and $Matches[1] -ne $ip -and $ls -notcontains $x){$ls+=$x}}};[IO.File]::WriteAllLines($p,[string[]]($ls|Select -First 16))}catch{}};function _ON($a){@(& $a 'devices' 2>$null|%{if($_ -match '^([^\t]+)\tdevice(\s|$)'){$Matches[1]}})};function _CL($a){foreach($l in (& $a 'devices' 2>$null)){if($l -match '^(\d{1,3}(?:\.\d{1,3}){3}:\d{1,5})\t(offline|device)(\s|$)'){if($Matches[2] -eq 'offline'){& $a 'disconnect' $Matches[1] 2>$null|Out-Null}else{_SV $Matches[1]}}}};function _M($a,$pat,$n){for($i=0;$i -lt $n;$i++){$v4=@();$ot=@();foreach($l in (& $a 'mdns' 'services' 2>$null)){if($l -match ($pat+'\.?\s+(\S+:\d+)')){$h=$Matches[1];if($h -match $_R){$v4+=$h}else{$ot+=$h}}};$v4=@($v4|Select -Unique);if($v4.Count){return $v4};$ot=@($ot|Select -Unique);if($ot.Count){return $ot};if($i+1 -lt $n){Start-Sleep -Milliseconds 800}};@()};function _CN($a,$t){if($t -notmatch '^[0-9A-Za-z.\[\]:-]+:\d{1,5}$'){return ''};if($a -match '\.(cmd|bat)$'){return ((& $a 'connect' $t 2>&1|Out-String).Trim())};$p=[Diagnostics.Process]::Start((New-Object Diagnostics.ProcessStartInfo $a,"connect $t" -Prop @{UseShellExecute=$false;RedirectStandardOutput=$true;RedirectStandardError=$true;CreateNoWindow=$true}));$o=$p.StandardOutput.ReadToEndAsync();$e=$p.StandardError.ReadToEndAsync();if(!$p.WaitForExit(3500)){try{$p.Kill()}catch{};return 'timeout'};($o.Result+"`n"+$e.Result).Trim()};function _SN{$p=_CP;if(!$p -or ![IO.File]::Exists($p)){return @()};$ns=@();if($env:EASYGIT_ADB_TEST_NETS){foreach($e in ($env:EASYGIT_ADB_TEST_NETS -split ',')){$q=$e.Split('/');if($q.Count -eq 2){$ns+=@{A=([ipaddress]$q[0]).Address;M=([ipaddress]$q[1]).Address}}}}else{foreach($u in ([Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()|?{$_.OperationalStatus -eq 'Up' -and $_.NetworkInterfaceType -notmatch 'Loopback|Tunnel'}|%{$_.GetIPProperties().UnicastAddresses}|?{$_.Address.AddressFamily -eq 'InterNetwork' -and $_.IPv4Mask -and $_.Address -match '^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)'})){$ns+=@{A=$u.Address.Address;M=$u.IPv4Mask.Address}}};if(!$ns.Count){return @()};$r=@();foreach($x in [IO.File]::ReadAllLines($p)){$x=$x.Trim();if($x -notmatch $_R){continue};$ip=$Matches[1];$pt=$Matches[2];try{$ca=([ipaddress]$ip).Address}catch{continue};if($ns|?{($ca -band $_.M) -eq ($_.A -band $_.M)}){if($r -notcontains $x){$r+=$x};$f="$ip`:5555";if($pt -ne '5555' -and $r -notcontains $f){$r+=$f}}};$r};function _AC($a){_CL $a;if((_ON $a).Count){return $true};$hit=$false;foreach($t in @(_M $a '_adb-tls-connect\._tcp' 3)){Write-Host "自动连接无线手机: $t" -ForegroundColor Cyan;$o=_CN $a $t;if($o){Write-Host $o};if($o -match $_OK){_SV $t;$hit=$true};if($o -match 'failed|refused|cannot'){Write-Host '提示：若未配对过此手机，请先点项目脚本 wifi:pair' -ForegroundColor Yellow}};if($hit -or (_ON $a).Count){return $true};foreach($t in @(_SN)){Write-Host "尝试重连同网段缓存设备: $t" -ForegroundColor Cyan;$o=_CN $a $t;if($o -match $_OK){Write-Host $o;_SV $t;return $true}};(_ON $a).Count -gt 0}"#;

#[cfg(windows)]
fn powershell_script(root: &Path, spec: &LaunchSpec) -> String {
    let directory = display_directory(root);
    let quote = |value: &str| format!("'{}'", value.replace('\'', "''"));
    match &spec.kind {
        LaunchKind::PackageManager { manager, name } => {
            let executable = if manager == "bun" {
                "bun.exe".to_owned()
            } else {
                format!("{manager}.cmd")
            };
            format!(
                "$ErrorActionPreference = 'Stop'; try {{ Set-Location -LiteralPath {}; Write-Host {}; & {} 'run' {}; if ($LASTEXITCODE -ne 0) {{ Write-Host ('Script exited with code ' + $LASTEXITCODE) -ForegroundColor Red }} }} catch {{ Write-Host $_.Exception.Message -ForegroundColor Red }}",
                quote(&directory),
                quote(&spec.display),
                quote(&executable),
                quote(name)
            )
        }
        LaunchKind::Flutter {
            args,
            auto_connect_wifi,
            show_adb_devices,
            debug_attach_loop,
            android_package,
        } => {
            let quoted_args = args
                .iter()
                .map(|arg| quote(arg))
                .collect::<Vec<_>>()
                .join(" ");
            let need_adb = *auto_connect_wifi || *show_adb_devices || android_package.is_some();
            let helpers = if need_adb {
                format!("{PS_ADB_HELPERS};")
            } else {
                String::new()
            };
            let wifi_step = if *auto_connect_wifi {
                "[void](_AC $a);"
            } else {
                ""
            };
            let adb_list_step = if *show_adb_devices {
                "Write-Host 'adb devices -l' -ForegroundColor Cyan;& $a 'devices' '-l';if((@(_ON $a)).Count -eq 0){Write-Host '提示：未发现已连接的 Android 设备；若手机已开无线调试，可点项目脚本 wifi:connect 手动输入 IP:端口' -ForegroundColor Yellow};"
            } else {
                ""
            };
            let keepalive_step = match android_package.as_deref() {
                Some(package) => format!(
                    "$pkg={};foreach($s in @(_ON $a)){{& $a '-s' $s 'shell' 'dumpsys' 'deviceidle' 'whitelist' (\"+$pkg\") 2>$null|Out-Null;& $a '-s' $s 'shell' 'appops' 'set' $pkg 'RUN_IN_BACKGROUND' 'allow' 2>$null|Out-Null;& $a '-s' $s 'shell' 'appops' 'set' $pkg 'RUN_ANY_IN_BACKGROUND' 'allow' 2>$null|Out-Null}};",
                    quote(package)
                ),
                None => String::new(),
            };
            let prep_def = if need_adb {
                format!(
                    "$prep={{$ErrorActionPreference='Continue';try{{$a=_F;if($a){{& $a 'start-server' 2>$null|Out-Null;{wifi_step}{adb_list_step}{keepalive_step}}}}}catch{{}};$global:LASTEXITCODE=0}};"
                )
            } else {
                "$prep={};".to_owned()
            };
            let attach_loop = if *debug_attach_loop {
                "if(-not [Console]::IsInputRedirected){while($true){Write-Host '';$retry=Read-Host '调试连接已结束：切回手机 App 后输入 r 重新 attach（免重新编译），直接回车结束';if($retry -notmatch '^[rR]$'){break};& $prep;Write-Host 'flutter attach';& 'flutter.bat' 'attach';if($LASTEXITCODE -ne 0){Write-Host ('Script exited with code ' + $LASTEXITCODE) -ForegroundColor Red}}}"
            } else {
                ""
            };
            format!(
                "$ErrorActionPreference = 'Stop'; try {{ Set-Location -LiteralPath {}; Write-Host {}; {helpers}{prep_def}& $prep; & 'flutter.bat' {}; if ($LASTEXITCODE -ne 0) {{ Write-Host ('Script exited with code ' + $LASTEXITCODE) -ForegroundColor Red }}; {attach_loop} }} catch {{ Write-Host $_.Exception.Message -ForegroundColor Red }}",
                quote(&directory),
                quote(&spec.display),
                quoted_args
            )
        }
        LaunchKind::AndroidWifiConnect => {
            format!(
                "$ErrorActionPreference='Continue';try{{Set-Location -LiteralPath {};Write-Host {};{PS_ADB_HELPERS};$a=_F;if(!$a){{Write-Host '未找到 adb，请安装 Android SDK 并配置 ANDROID_HOME 或将 platform-tools 加入 PATH' -ForegroundColor Red;return}};& $a 'start-server' 2>$null|Out-Null;$ok=_AC $a;if(!$ok){{Write-Host '未自动发现或重连同 Wi-Fi 无线调试设备（首次使用请先点 wifi:pair 配对）' -ForegroundColor Yellow;$m=(Read-Host '请手动输入手机无线调试 IP:端口（回车跳过）').Trim();if($m){{$o=(& $a 'connect' $m 2>&1|Out-String).Trim();if($o){{Write-Host $o}};if($o -match $_OK){{_SV $m}}}}}};$w=@(_ON $a|?{{$_ -match $_R -and $Matches[2] -ne '5555'}})[0];if(-not [Console]::IsInputRedirected -and $w -and $w -match $_R){{$ip=$Matches[1];$fix=(Read-Host ('已连接 '+$w+'。是否切换为固定 '+$ip+':5555（仅建议家庭 Wi-Fi，手机重启后恢复；输入 y 切换，直接回车跳过）')).Trim();if($fix -match '^[yY]$'){{& $a '-s' $w 'tcpip' '5555';sleep -m 1500;$t5=$ip+':5555';$o=_CN $a $t5;if($o){{Write-Host $o}};if($o -match $_OK){{_SV $t5}}}}}};& $a 'devices' '-l'}}catch{{Write-Host $_.Exception.Message -ForegroundColor Red}}",
                quote(&directory),
                quote(&spec.display)
            )
        }
        LaunchKind::AndroidWifiPair => {
            format!(
                "$ErrorActionPreference='Continue';try{{Set-Location -LiteralPath {};Write-Host {};{PS_ADB_HELPERS};$a=_F;if(!$a){{Write-Host '未找到 adb，请安装 Android SDK 并配置 ANDROID_HOME 或将 platform-tools 加入 PATH' -ForegroundColor Red;return}};Write-Host '请在手机打开：开发者选项 -> 无线调试 -> 使用配对码配对设备' -ForegroundColor Cyan;& $a 'start-server' 2>$null|Out-Null;$ps=@(_M $a '_adb-tls-pairing\\._tcp' 3);if($ps.Count){{Write-Host ('已发现配对地址: '+$ps[0]) -ForegroundColor Cyan;$addr=(Read-Host '直接回车使用该地址，或手动输入 IP:端口').Trim();if(!$addr){{$addr=$ps[0]}}}}else{{$addr=(Read-Host '请输入手机显示的配对 IP:端口').Trim()}};$code=(Read-Host '请输入 6 位配对码').Trim();if($addr -and $code){{& $a 'pair' $addr $code;if($LASTEXITCODE -eq 0){{$ts=@(_M $a '_adb-tls-connect\\._tcp' 3);if($ts.Count){{foreach($t in $ts){{$o=_CN $a $t;if($o){{Write-Host $o}};if($o -match $_OK){{_SV $t}}}}}}else{{$m=(Read-Host '配对成功，请输入无线调试主页的 IP:端口以立即连接（回车跳过）').Trim();if($m){{$o=(& $a 'connect' $m 2>&1|Out-String).Trim();if($o){{Write-Host $o}};if($o -match $_OK){{_SV $m}}}}}}}}}};& $a 'devices' '-l'}}catch{{Write-Host $_.Exception.Message -ForegroundColor Red}}",
                quote(&directory),
                quote(&spec.display)
            )
        }
    }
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
const SH_ADB_HELPERS: &str = r#"find_adb(){ if command -v adb >/dev/null 2>&1; then command -v adb; return; fi; for d in "$ANDROID_HOME" "$ANDROID_SDK_ROOT" "$HOME/Library/Android/sdk" "$HOME/Android/Sdk"; do [ -n "$d" ] && [ -x "$d/platform-tools/adb" ] && { printf '%s' "$d/platform-tools/adb"; return; }; done; }; cache_path(){ if [ -n "$EASYGIT_ADB_WIFI_CACHE" ]; then printf '%s' "$EASYGIT_ADB_WIFI_CACHE"; else printf '%s/easygit/adb-wifi-cache.txt' "${XDG_STATE_HOME:-$HOME/.local/state}"; fi; }; save_wifi(){ t="$1"; case "$t" in *.*.*.*:*) ;; *) return ;; esac; ip="${t%:*}"; p=$(cache_path); mkdir -p "$(dirname "$p")" 2>/dev/null || return; { printf '%s\n' "$t"; [ -f "$p" ] && grep -Ev "^${ip}:" "$p" 2>/dev/null; } | head -n 16 >"$p.tmp" 2>/dev/null && mv "$p.tmp" "$p" 2>/dev/null || true; }; clean_wifi(){ a="$1"; "$a" devices 2>/dev/null | awk 'NR>1 && $2=="offline" && $1 ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+:[0-9]+$/ {print $1}' | while IFS= read -r d; do "$a" disconnect "$d" >/dev/null 2>&1 || true; done; "$a" devices 2>/dev/null | awk 'NR>1 && $2=="device" && $1 ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+:[0-9]+$/ {print $1}' | while IFS= read -r d; do save_wifi "$d"; done; }; find_mdns(){ a="$1"; pat="$2"; n="$3"; i=0; while [ "$i" -lt "$n" ]; do out=$("$a" mdns services 2>/dev/null | awk -v p="$pat" '$2 ~ p {print $3}' | sort -u); if [ -n "$out" ]; then v4=$(printf '%s\n' "$out" | grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+:[0-9]+$' || true); if [ -n "$v4" ]; then printf '%s\n' "$v4"; else printf '%s\n' "$out"; fi; return; fi; i=$((i+1)); [ "$i" -lt "$n" ] && sleep 1; done; }; local_prefixes(){ (ifconfig 2>/dev/null || ip -4 addr 2>/dev/null) | awk '{for(i=1;i<=NF;i++) if($i ~ /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[0-1])\.)/){sub(/\/.*/,"",$i); split($i,a,"."); if(length(a)==4) print a[1]"."a[2]"."a[3]"."}}' | sort -u; }; same_net_cached(){ p=$(cache_path); [ -f "$p" ] || return; pfxs=$(local_prefixes); [ -n "$pfxs" ] || return; while IFS= read -r x; do case "$x" in *.*.*.*:*) ip="${x%:*}"; pt="${x#*:}"; for pf in $pfxs; do case "$ip" in "$pf"*) printf '%s\n' "$x"; [ "$pt" != "5555" ] && printf '%s:5555\n' "$ip"; break ;; esac; done ;; esac; done <"$p" | awk '!seen[$0]++'; }; auto_connect(){ a="$1"; clean_wifi "$a"; if "$a" devices 2>/dev/null | grep -Eq '^[^[:space:]]+[[:space:]]+device([[:space:]]|$)'; then return 0; fi; hit=0; for t in $(find_mdns "$a" '_adb-tls-connect\._tcp' 3); do printf '自动连接无线手机: %s\n' "$t"; o=$("$a" connect "$t" 2>&1 || true); [ -n "$o" ] && printf '%s\n' "$o"; case "$o" in *"connected to"*|*"already connected"*) save_wifi "$t"; hit=1 ;; esac; done; if [ "$hit" -eq 1 ] || "$a" devices 2>/dev/null | grep -Eq '^[^[:space:]]+[[:space:]]+device([[:space:]]|$)'; then return 0; fi; for t in $(same_net_cached); do printf '尝试重连同网段缓存设备: %s\n' "$t"; o=$("$a" connect "$t" 2>&1 || true); case "$o" in *"connected to"*|*"already connected"*) printf '%s\n' "$o"; save_wifi "$t"; return 0 ;; esac; done; "$a" devices 2>/dev/null | grep -Eq '^[^[:space:]]+[[:space:]]+device([[:space:]]|$)'; }"#;

#[cfg(not(windows))]
fn shell_script(root: &Path, spec: &LaunchSpec) -> String {
    let quote = |value: &str| format!("'{}'", value.replace('\'', "'\\''"));
    let cd = format!("cd -- {}", quote(&root.to_string_lossy()));
    let body = match &spec.kind {
        LaunchKind::PackageManager { manager, name } => {
            format!("{} run {}", quote(manager), quote(name))
        }
        LaunchKind::Flutter {
            args,
            auto_connect_wifi,
            show_adb_devices,
            debug_attach_loop,
            android_package,
        } => {
            let quoted_args = args
                .iter()
                .map(|arg| quote(arg))
                .collect::<Vec<_>>()
                .join(" ");
            let need_adb = *auto_connect_wifi || *show_adb_devices || android_package.is_some();
            let wifi_step = if *auto_connect_wifi {
                "auto_connect \"$ADB\" || true; "
            } else {
                ""
            };
            let adb_list_step = if *show_adb_devices {
                "echo 'adb devices -l'; \"$ADB\" devices -l; if ! \"$ADB\" devices 2>/dev/null | grep -Eq '^[^[:space:]]+[[:space:]]+device([[:space:]]|$)'; then echo '提示：未发现已连接的 Android 设备；若手机已开无线调试，可点项目脚本 wifi:connect 手动输入 IP:端口'; fi; "
            } else {
                ""
            };
            let keepalive_step = match android_package.as_deref() {
                Some(package) => format!(
                    "for s in $(\"$ADB\" devices 2>/dev/null | awk 'NR>1 && $2==\"device\" {{print $1}}'); do \"$ADB\" -s \"$s\" shell dumpsys deviceidle whitelist +{} >/dev/null 2>&1 || true; \"$ADB\" -s \"$s\" shell appops set {} RUN_IN_BACKGROUND allow >/dev/null 2>&1 || true; \"$ADB\" -s \"$s\" shell appops set {} RUN_ANY_IN_BACKGROUND allow >/dev/null 2>&1 || true; done; ",
                    quote(package),
                    quote(package),
                    quote(package)
                ),
                None => String::new(),
            };
            let prep = if need_adb {
                format!(
                    "{SH_ADB_HELPERS}; prep_adb(){{ ADB=$(find_adb); if [ -n \"$ADB\" ]; then \"$ADB\" start-server >/dev/null 2>&1; {wifi_step}{adb_list_step}{keepalive_step}fi; }}; "
                )
            } else {
                "prep_adb(){ :; }; ".to_owned()
            };
            let attach_loop = if *debug_attach_loop {
                "; if [ -t 0 ]; then while true; do printf '\\n调试连接已结束：切回手机 App 后输入 r 重新 attach（免重新编译），直接回车结束: '; IFS= read -r retry || break; case \"$retry\" in r|R) prep_adb; 'flutter' attach ;; *) break ;; esac; done; fi"
            } else {
                ""
            };
            format!("{prep}prep_adb; 'flutter' {quoted_args}{attach_loop}")
        }
        LaunchKind::AndroidWifiConnect => format!(
            "{SH_ADB_HELPERS}; ADB=$(find_adb); if [ -z \"$ADB\" ]; then echo '未找到 adb，请安装 Android SDK 并配置 ANDROID_HOME'; else \"$ADB\" start-server >/dev/null 2>&1; if ! auto_connect \"$ADB\"; then printf '未自动发现或重连无线调试设备，请输入 IP:端口（回车跳过）: '; IFS= read -r m; if [ -n \"$m\" ]; then o=$(\"$ADB\" connect \"$m\" 2>&1 || true); [ -n \"$o\" ] && printf '%s\\n' \"$o\"; case \"$o\" in *\"connected to\"*|*\"already connected\"*) save_wifi \"$m\" ;; esac; fi; fi; \"$ADB\" devices -l; fi"
        ),
        LaunchKind::AndroidWifiPair => format!(
            "{SH_ADB_HELPERS}; ADB=$(find_adb); if [ -z \"$ADB\" ]; then echo '未找到 adb，请安装 Android SDK 并配置 ANDROID_HOME'; else echo '请在手机打开：开发者选项 -> 无线调试 -> 使用配对码配对设备'; \"$ADB\" start-server >/dev/null 2>&1; p0=$(find_mdns \"$ADB\" '_adb-tls-pairing\\._tcp' 3 | head -n 1); if [ -n \"$p0\" ]; then printf '已发现配对地址: %s\\n直接回车使用该地址，或手动输入 IP:端口: ' \"$p0\"; IFS= read -r addr; [ -z \"$addr\" ] && addr=\"$p0\"; else printf '请输入配对 IP:端口: '; IFS= read -r addr; fi; printf '请输入 6 位配对码: '; IFS= read -r code; if [ -n \"$addr\" ] && [ -n \"$code\" ] && \"$ADB\" pair \"$addr\" \"$code\"; then ts=$(find_mdns \"$ADB\" '_adb-tls-connect\\._tcp' 3); for t in $ts; do o=$(\"$ADB\" connect \"$t\" 2>&1 || true); [ -n \"$o\" ] && printf '%s\\n' \"$o\"; case \"$o\" in *\"connected to\"*|*\"already connected\"*) save_wifi \"$t\" ;; esac; done; fi; \"$ADB\" devices -l; fi"
        ),
    };
    format!("{cd} && {{ {body}; }}; exec \"${{SHELL:-/bin/sh}}\"")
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

#[cfg(windows)]
fn cmd_directory(path: &str) -> Result<String, String> {
    let directory = display_directory(&crate::git::repository_root(path)?);
    if directory.starts_with(r"\\") {
        return Err("CMD 不支持将网络共享路径作为工作目录，请先映射为驱动器。".into());
    }
    Ok(directory)
}

#[cfg(windows)]
pub fn open_terminal(path: &str) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let directory = cmd_directory(path)?;
    let executable = std::env::var_os("SystemRoot")
        .map(|root| Path::new(&root).join(r"System32\cmd.exe"))
        .filter(|path| path.is_file())
        .ok_or("找不到系统的 cmd.exe。")?;
    // Pass the project only as the working directory. /D disables CMD AutoRun.
    if launch_via_desktop_shell(
        &executable.to_string_lossy(),
        "/D",
        &directory,
        SW_SHOWNORMAL.0,
    )
    .is_ok()
    {
        return Ok(());
    }
    Command::new(executable)
        .arg("/D")
        .current_dir(directory)
        .creation_flags(CREATE_NEW_CONSOLE)
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("无法打开 CMD 终端：{error}"))
}

#[cfg(not(windows))]
pub fn open_terminal(_path: &str) -> Result<(), String> {
    Err("CMD 终端仅支持 Windows。".into())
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
                .kind,
            LaunchKind::PackageManager {
                manager: "npm".into(),
                name: "tauri:dev".into()
            }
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
    fn parses_android_application_id_and_rejects_unsafe_values() {
        assert_eq!(
            parse_android_application_id(
                "// applicationId = \"com.ignored.old\"\n/* applicationId = \"com.ignored.block\" */\ndefaultConfig {\n    applicationId = \"com.wuxian.punchin\"\n}"
            )
            .as_deref(),
            Some("com.wuxian.punchin")
        );
        assert_eq!(
            parse_android_application_id(
                "defaultConfig {\n    applicationId 'com.wuxian.app_2'\n}"
            )
            .as_deref(),
            Some("com.wuxian.app_2")
        );
        assert!(parse_android_application_id("applicationId = \"com.wuxian.$flavor\"").is_none());
        assert!(parse_android_application_id("applicationId = \"com.wuxian;calc\"").is_none());
        assert!(parse_android_application_id("applicationId = \"nodot\"").is_none());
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
        for android_only in ["wifi:connect", "wifi:pair", "build:apk"] {
            assert!(!without_android
                .scripts
                .iter()
                .any(|script| script.name == android_only));
        }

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
                "attach",
                "run:release",
                "wifi:connect",
                "wifi:pair",
                "devices",
                "build:apk",
                "pub:get",
                "clean",
                "test"
            ]
        );
        assert_eq!(with_android.scripts[0].command, "flutter run");
        assert_eq!(with_android.scripts[1].command, "flutter attach");
        assert_eq!(with_android.scripts[2].command, "flutter run --release");
        assert_eq!(with_android.scripts[3].command, "adb wifi connect");
        assert_eq!(with_android.scripts[4].command, "adb wifi pair");

        let spec = validate_run(root, "run:release", "flutter run --release", "flutter").unwrap();
        assert_eq!(
            spec.kind,
            LaunchKind::Flutter {
                args: vec!["run".into(), "--release".into()],
                auto_connect_wifi: true,
                show_adb_devices: false,
                debug_attach_loop: false,
                android_package: None,
            }
        );
        assert_eq!(spec.display, "flutter run --release");
        assert_eq!(
            validate_run(root, "attach", "flutter attach", "flutter")
                .unwrap()
                .kind,
            LaunchKind::Flutter {
                args: vec!["attach".into()],
                auto_connect_wifi: true,
                show_adb_devices: false,
                debug_attach_loop: true,
                android_package: None,
            }
        );
        assert_eq!(
            validate_run(root, "devices", "flutter devices", "flutter")
                .unwrap()
                .kind,
            LaunchKind::Flutter {
                args: vec!["devices".into()],
                auto_connect_wifi: true,
                show_adb_devices: true,
                debug_attach_loop: false,
                android_package: None,
            }
        );
        assert_eq!(
            resolve_launch_spec(root, "flutter", "devices", false)
                .unwrap()
                .kind,
            LaunchKind::Flutter {
                args: vec!["devices".into()],
                auto_connect_wifi: false,
                show_adb_devices: false,
                debug_attach_loop: false,
                android_package: None,
            }
        );
        assert_eq!(
            validate_run(root, "wifi:connect", "adb wifi connect", "flutter")
                .unwrap()
                .kind,
            LaunchKind::AndroidWifiConnect
        );
        assert_eq!(
            validate_run(root, "wifi:pair", "adb wifi pair", "flutter")
                .unwrap()
                .kind,
            LaunchKind::AndroidWifiPair
        );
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
    fn cmd_uses_repository_root_without_requiring_scripts() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("项目 & demo (100%)");
        let nested = root.join("src");
        fs::create_dir_all(&nested).unwrap();
        assert!(Command::new("git")
            .args(["init", "-q"])
            .current_dir(&root)
            .status()
            .unwrap()
            .success());
        assert_eq!(
            cmd_directory(nested.to_str().unwrap()).unwrap(),
            display_directory(&root.canonicalize().unwrap())
        );
        assert!(cmd_directory("").is_err());
        assert!(cmd_directory(root.join("missing").to_str().unwrap()).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn powershell_uses_literal_directory_and_keeps_terminal_open() {
        let root = Path::new("C:\\work\\project's & demo");
        let spec = resolve_launch_spec(root, "pnpm", "tauri:dev", false).unwrap();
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
        let bun_spec = resolve_launch_spec(root, "bun", "dev", false).unwrap();
        assert!(
            powershell_script(Path::new("\\\\?\\UNC\\server\\share"), &bun_spec)
                .contains("'\\\\server\\share'")
        );
        let flutter_spec = resolve_launch_spec(root, "flutter", "run:release", true).unwrap();
        let flutter_ps = powershell_script(root, &flutter_spec);
        assert!(flutter_ps.contains("Write-Host 'flutter run --release'"));
        assert!(flutter_ps.contains("_adb-tls-connect"));
        assert!(flutter_ps.contains("& 'flutter.bat' 'run' '--release'"));
        assert!(!flutter_ps.contains("dumpsys"));

        let flutter_dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(flutter_dir.path().join("android/app")).unwrap();
        fs::write(
            flutter_dir.path().join("android/app/build.gradle.kts"),
            "android { defaultConfig { applicationId = \"com.wuxian.punchin\" } }",
        )
        .unwrap();
        let run_spec = resolve_launch_spec(flutter_dir.path(), "flutter", "run", true).unwrap();
        let run_ps = powershell_script(flutter_dir.path(), &run_spec);
        assert!(run_ps.contains("'com.wuxian.punchin'"));
        assert!(run_ps.contains("deviceidle"));
        assert!(run_ps.contains("RUN_ANY_IN_BACKGROUND"));
        assert!(run_ps.contains("& 'flutter.bat' 'attach'"));
    }

    #[cfg(windows)]
    #[test]
    fn flutter_wifi_scripts_parse_and_auto_connect_mdns_in_powershell() {
        use std::os::windows::process::CommandExt;
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        fs::create_dir_all(root.join("android/app")).unwrap();
        fs::write(
            root.join("android/app/build.gradle.kts"),
            "android { defaultConfig { applicationId = \"com.wuxian.punchin\" } }",
        )
        .unwrap();
        let bin = root.join("mock-bin");
        fs::create_dir(&bin).unwrap();
        let log = root.join("calls.log");
        // Mock adb.cmd: writes stderr on start-server (tests PS5.1 NativeCommandError safety),
        // reports no online devices, advertises an mDNS wireless target, and logs connect calls.
        fs::write(
            bin.join("adb.cmd"),
            format!(
                "@echo off\r\nif \"%1\"==\"start-server\" (echo * daemon started successfully 1>&2 & exit /b 0)\r\nif \"%1\"==\"devices\" (echo List of devices attached & exit /b 0)\r\nif \"%1\"==\"mdns\" (echo List of discovered mdns services & echo adb-TEST-123\t_adb-tls-connect._tcp\t192.168.1.88:41234 & exit /b 0)\r\nif \"%1\"==\"connect\" (echo adb:%1:%2>>\"{}\" & echo connected to %2 & exit /b 0)\r\nexit /b 0\r\n",
                log.display()
            ),
        )
        .unwrap();
        fs::write(
            bin.join("flutter.bat"),
            format!(
                "@echo off\r\necho flutter:%*>>\"{}\"\r\nexit /b 0\r\n",
                log.display()
            ),
        )
        .unwrap();

        let path_env = format!(
            "{};{}",
            bin.display(),
            std::env::var("PATH").unwrap_or_default()
        );
        // 1. Validate PowerShell 5.1 syntax and safe encoded argument length of all Flutter scripts.
        for name in [
            "run",
            "attach",
            "run:release",
            "wifi:connect",
            "wifi:pair",
            "devices",
        ] {
            let spec = resolve_launch_spec(root, "flutter", name, true).unwrap();
            let script = powershell_script(root, &spec);
            let encoded = encoded_powershell_args(&script, true);
            assert!(
                encoded.len() < 16000,
                "encoded args unexpectedly long for {name}: {}",
                encoded.len()
            );
            let check = format!(
                "$err=$null;[void][System.Management.Automation.Language.Parser]::ParseInput(@'\n{script}\n'@,[ref]$null,[ref]$err);if($err.Count -gt 0){{Write-Error ($err -join ';');exit 1}}"
            );
            let mut cmd = Command::new(powershell_executable());
            cmd.args(["-NoLogo", "-NoProfile", "-Command", &check])
                .creation_flags(0x08000000);
            let output =
                crate::process::output_with_timeout(&mut cmd, std::time::Duration::from_secs(20))
                    .unwrap();
            assert!(
                output.status.success(),
                "syntax error in {name}: {}",
                String::from_utf8_lossy(&output.stderr)
            );
        }

        // 2. Execute `run` script end-to-end and verify auto Wi-Fi connect happens before flutter run.
        let cache_file = root.join("wifi-cache.txt");
        let run_spec = resolve_launch_spec(root, "flutter", "run", true).unwrap();
        let mut command = Command::new(powershell_executable());
        command
            .args([
                "-NoLogo",
                "-NoProfile",
                "-Command",
                &powershell_script(root, &run_spec),
            ])
            .env("PATH", &path_env)
            .env("EASYGIT_ADB_WIFI_CACHE", &cache_file)
            .env_remove("ANDROID_HOME")
            .env_remove("ANDROID_SDK_ROOT")
            .stdin(Stdio::null())
            .creation_flags(0x08000000);
        let result =
            crate::process::output_with_timeout(&mut command, std::time::Duration::from_secs(30))
                .unwrap();
        assert!(
            result.status.success(),
            "stdout: {}\nstderr: {}",
            String::from_utf8_lossy(&result.stdout),
            String::from_utf8_lossy(&result.stderr)
        );
        let recorded = fs::read_to_string(&log).unwrap();
        let lines: Vec<&str> = recorded.lines().map(str::trim).collect();
        assert_eq!(lines, ["adb:connect:192.168.1.88:41234", "flutter:run"]);
        let saved_cache = fs::read_to_string(&cache_file).unwrap();
        assert_eq!(saved_cache.trim(), "192.168.1.88:41234");
    }

    #[cfg(windows)]
    #[test]
    fn flutter_devices_cleans_offline_and_falls_back_to_same_subnet_cache() {
        use std::os::windows::process::CommandExt;
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        fs::create_dir_all(root.join("android/app")).unwrap();
        let bin = root.join("mock-bin");
        fs::create_dir(&bin).unwrap();
        let log = root.join("calls.log");
        let cache_file = root.join("wifi-cache.txt");
        // Office subnet entry should be skipped when current LAN is 192.168.10.0/24.
        fs::write(&cache_file, "10.20.30.88:41111\r\n192.168.10.2:40787\r\n").unwrap();
        // Mock adb.cmd: reports an offline wireless device, empty mDNS, rejects stale port 40787,
        // accepts fixed port 5555, and logs disconnect/connect/devices -l calls.
        fs::write(
            bin.join("adb.cmd"),
            format!(
                "@echo off\r\nif \"%1\"==\"start-server\" (exit /b 0)\r\nif \"%1\"==\"devices\" (\r\n  if \"%2\"==\"-l\" (echo adb:devices:-l>>\"{log}\" & echo List of devices attached & echo 192.168.10.2:5555\tdevice model:PKC110 & exit /b 0)\r\n  echo List of devices attached\r\n  echo 192.168.10.2:39000\toffline\r\n  exit /b 0\r\n)\r\nif \"%1\"==\"disconnect\" (echo adb:disconnect:%2>>\"{log}\" & exit /b 0)\r\nif \"%1\"==\"mdns\" (echo List of discovered mdns services & exit /b 0)\r\nif \"%1\"==\"connect\" (\r\n  echo adb:connect:%2>>\"{log}\"\r\n  if \"%2\"==\"192.168.10.2:5555\" (echo connected to %2 & exit /b 0)\r\n  echo cannot connect to %2: Connection refused & exit /b 0\r\n)\r\nexit /b 0\r\n",
                log = log.display()
            ),
        )
        .unwrap();
        fs::write(
            bin.join("flutter.bat"),
            format!(
                "@echo off\r\necho flutter:%*>>\"{}\"\r\nexit /b 0\r\n",
                log.display()
            ),
        )
        .unwrap();

        let path_env = format!(
            "{};{}",
            bin.display(),
            std::env::var("PATH").unwrap_or_default()
        );
        let devices_spec = resolve_launch_spec(root, "flutter", "devices", true).unwrap();
        let mut command = Command::new(powershell_executable());
        command
            .args([
                "-NoLogo",
                "-NoProfile",
                "-Command",
                &powershell_script(root, &devices_spec),
            ])
            .env("PATH", &path_env)
            .env("EASYGIT_ADB_WIFI_CACHE", &cache_file)
            .env("EASYGIT_ADB_TEST_NETS", "192.168.10.3/255.255.255.0")
            .env_remove("ANDROID_HOME")
            .env_remove("ANDROID_SDK_ROOT")
            .stdin(Stdio::null())
            .creation_flags(0x08000000);
        let result =
            crate::process::output_with_timeout(&mut command, std::time::Duration::from_secs(30))
                .unwrap();
        assert!(
            result.status.success(),
            "stdout: {}\nstderr: {}",
            String::from_utf8_lossy(&result.stdout),
            String::from_utf8_lossy(&result.stderr)
        );
        let recorded = fs::read_to_string(&log).unwrap();
        let lines: Vec<&str> = recorded.lines().map(str::trim).collect();
        assert_eq!(
            lines,
            [
                "adb:disconnect:192.168.10.2:39000",
                "adb:connect:192.168.10.2:40787",
                "adb:connect:192.168.10.2:5555",
                "adb:devices:-l",
                "flutter:devices",
            ]
        );
        let cache_lines: Vec<String> = fs::read_to_string(&cache_file)
            .unwrap()
            .lines()
            .map(|line| line.trim().to_owned())
            .filter(|line| !line.is_empty())
            .collect();
        assert_eq!(cache_lines, ["192.168.10.2:5555", "10.20.30.88:41111"]);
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
        let spec = resolve_launch_spec(&root, "npm", "verify:cwd", false).unwrap();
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
        let spec = resolve_launch_spec(
            Path::new("C:\\项目\\O'Brien & demo"),
            "pnpm",
            "dev:local",
            false,
        )
        .unwrap();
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
