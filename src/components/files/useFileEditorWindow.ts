import { useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { invokeCommand } from '../../services/git';

const editorUrl = '/file-editor.html';

function mirrorStyles(target: Document) {
  const copies = new Map<HTMLStyleElement | HTMLLinkElement, HTMLElement>();
  const sync = () => {
    const styles = new Set(document.head.querySelectorAll<HTMLStyleElement | HTMLLinkElement>('style, link[rel="stylesheet"]'));
    for (const [source, copy] of copies) {
      if (!styles.has(source)) { copy.remove(); copies.delete(source); }
    }
    for (const source of styles) {
      const copy = copies.get(source);
      if (!copy) {
        const clone = target.importNode(source, true);
        clone.nonce = source.nonce;
        target.head.append(clone);
        copies.set(source, clone);
      } else if (source.tagName === 'STYLE' && copy.textContent !== source.textContent) {
        copy.textContent = source.textContent;
      }
    }
  };
  sync();
  const observer = new MutationObserver(sync);
  observer.observe(document.head, { childList: true, subtree: true, characterData: true });
  return () => { observer.disconnect(); for (const copy of copies.values()) copy.remove(); };
}

function waitForEditorDocument(popup: Window, signal: AbortSignal): Promise<Document> {
  return new Promise((resolve, reject) => {
    const deadline = performance.now() + 8000;
    const check = () => {
      if (signal.aborted) { reject(signal.reason); return; }
      try {
        if (popup.location.pathname === editorUrl && popup.document.getElementById('root')) {
          resolve(popup.document);
          return;
        }
      } catch { /* A newly created webview can briefly have a different origin. */ }
      if (popup.closed || performance.now() >= deadline) { reject(new Error('编辑器窗口加载超时')); return; }
      window.setTimeout(check, 40);
    };
    check();
  });
}

export function useFileEditorWindow(enabled: boolean, visible: boolean, confirming: boolean, theme: 'light' | 'dark',
  editorDocument: Document | null, setEditorDocument: (value: Document | null) => void,
  close: () => Promise<void>, notify: (message: string, error?: boolean) => void) {
  const [failed, setFailed] = useState(false);
  const popup = useRef<Window | null>(null);
  const callbacks = useRef({ close, notify, theme });
  callbacks.current = { close, notify, theme };

  useEffect(() => {
    if (!enabled) return;
    const subscription = listen('easygit://file-editor-close-requested', () => { void callbacks.current.close(); });
    void subscription.catch(error => callbacks.current.notify(`无法监听编辑器关闭请求：${String(error)}`, true));
    return () => { void subscription.then(unlisten => unlisten(), () => {}); };
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    if (!visible) {
      if (popup.current) void invokeCommand('set_file_editor_visibility', { visible: false }).catch(error => callbacks.current.notify(String(error), true));
      return;
    }

    setFailed(false);
    const controller = new AbortController();
    void (async () => {
      try {
        if (!popup.current || popup.current.closed) {
          popup.current = window.open(editorUrl, 'file-editor', 'popup');
          if (!popup.current) throw new Error('无法创建编辑器窗口');
        }
        const target = await waitForEditorDocument(popup.current, controller.signal);
        if (controller.signal.aborted) return;
        target.documentElement.dataset.theme = callbacks.current.theme;
        target.documentElement.style.colorScheme = callbacks.current.theme;
        setEditorDocument(target);
        await invokeCommand('set_file_editor_visibility', { visible: true });
      } catch (error) {
        if (controller.signal.aborted) return;
        setFailed(true);
        setEditorDocument(null);
        callbacks.current.notify(`无法打开独立编辑器窗口：${String(error)}`, true);
        if (popup.current) void invokeCommand('set_file_editor_visibility', { visible: false }).catch(console.error);
      }
    })();
    return () => controller.abort();
  }, [enabled, visible, setEditorDocument]);

  useEffect(() => {
    if (!editorDocument || failed) return;
    const stop = mirrorStyles(editorDocument);
    const preventContextMenu = (event: MouseEvent) => event.preventDefault();
    const preventReload = (event: KeyboardEvent) => {
      if (event.key === 'F5' || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'r')) event.preventDefault();
    };
    editorDocument.addEventListener('contextmenu', preventContextMenu, true);
    editorDocument.addEventListener('keydown', preventReload, true);
    return () => {
      stop();
      editorDocument.removeEventListener('contextmenu', preventContextMenu, true);
      editorDocument.removeEventListener('keydown', preventReload, true);
    };
  }, [editorDocument, failed]);

  useEffect(() => {
    if (!editorDocument) return;
    editorDocument.documentElement.dataset.theme = theme;
    editorDocument.documentElement.style.colorScheme = theme;
  }, [editorDocument, theme]);

  const focus = () => {
    if (enabled && visible && editorDocument && !failed && !editorDocument.hasFocus()) {
      void invokeCommand('set_file_editor_visibility', { visible: true }).catch(error => callbacks.current.notify(String(error), true));
    }
  };

  useEffect(() => { if (confirming) focus(); }, [enabled, visible, confirming, failed]);

  return { focus, inline: !enabled || failed };
}
