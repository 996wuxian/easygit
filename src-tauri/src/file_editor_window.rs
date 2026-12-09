use tauri::{
    webview::NewWindowResponse, App, Emitter, Manager, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};

const LABEL: &str = "file-editor";
const CLOSE_REQUESTED: &str = "easygit://file-editor-close-requested";

pub fn setup(app: &App) -> tauri::Result<()> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "main")
        .expect("未配置 easygit 主窗口");
    let handle = app.handle().clone();
    WebviewWindowBuilder::from_config(app, config)?
        .on_new_window(move |url, features| {
            let local = if cfg!(dev) {
                handle
                    .config()
                    .build
                    .dev_url
                    .as_ref()
                    .is_some_and(|dev| dev.origin() == url.origin())
            } else {
                matches!(
                    (url.scheme(), url.host_str()),
                    ("http", Some("tauri.localhost")) | ("tauri", Some("localhost"))
                ) && url.port().is_none()
            };
            if !local
                || url.path() != "/file-editor.html"
                || url.query().is_some()
                || url.fragment().is_some()
            {
                return NewWindowResponse::Deny;
            }

            let target = url.clone();
            let window = WebviewWindowBuilder::new(
                &handle,
                LABEL,
                WebviewUrl::External("about:blank".parse().unwrap()),
            )
            .window_features(features)
            .title("项目文件编辑器")
            .inner_size(1160.0, 780.0)
            .min_inner_size(700.0, 440.0)
            .center()
            .visible(false)
            .devtools(false)
            .on_navigation(move |next| next == &target || next.as_str() == "about:blank")
            .build();
            match window {
                Ok(window) => {
                    let app = handle.clone();
                    window.on_window_event(move |event| {
                        if let WindowEvent::CloseRequested { api, .. } = event {
                            api.prevent_close();
                            if let Err(error) = app.emit_to("main", CLOSE_REQUESTED, ()) {
                                eprintln!("无法请求关闭项目文件编辑器：{error}");
                            }
                        }
                    });
                    NewWindowResponse::Create { window }
                }
                Err(error) => {
                    eprintln!("无法创建项目文件编辑器窗口：{error}");
                    NewWindowResponse::Deny
                }
            }
        })
        .build()?;
    Ok(())
}

#[tauri::command]
pub fn set_file_editor_visibility(window: WebviewWindow, visible: bool) -> Result<(), String> {
    if window.label() != "main" {
        return Err("只有主窗口可以控制项目文件编辑器窗口。".into());
    }
    let Some(editor) = window.get_webview_window(LABEL) else {
        return if visible {
            Err("项目文件编辑器窗口不可用。".into())
        } else {
            Ok(())
        };
    };
    let result = if visible {
        editor
            .show()
            .and_then(|_| editor.is_minimized())
            .and_then(|minimized| {
                if minimized {
                    editor.unminimize()
                } else {
                    Ok(())
                }
            })
            .and_then(|_| editor.set_focus())
    } else {
        editor.hide()
    };
    result.map_err(|error| error.to_string())
}
