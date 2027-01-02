import { useEffect, useRef, useState } from 'react';
import { IconLoader2, IconPower } from '@tabler/icons-react';
import { getAutostartEnabled, setAutostartEnabled } from '../services/autostart';
import { isDesktop } from '../services/git';

type Status = 'desktop-only' | 'loading' | 'ready' | 'saving' | 'error';

export function AutostartSetting({ notify }: {
  notify: (message: string, error?: boolean) => void;
}) {
  const desktop = isDesktop();
  const [enabled, setEnabled] = useState(false);
  const [status, setStatus] = useState<Status>(() => (desktop ? 'loading' : 'desktop-only'));
  const [error, setError] = useState('');
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    let cancelled = false;
    if (!desktop) {
      setStatus('desktop-only');
      return () => {
        mountedRef.current = false;
      };
    }
    setStatus('loading');
    setError('');
    void getAutostartEnabled().then(value => {
      if (cancelled) return;
      setEnabled(Boolean(value));
      setStatus('ready');
    }).catch(loadError => {
      if (cancelled) return;
      setError(String(loadError));
      setStatus('error');
    });
    return () => {
      cancelled = true;
      mountedRef.current = false;
    };
  }, [desktop]);

  async function toggle() {
    if (!desktop || status !== 'ready') return;
    const next = !enabled;
    setStatus('saving');
    try {
      const actual = await setAutostartEnabled(next);
      if (mountedRef.current) {
        setEnabled(Boolean(actual));
        setStatus('ready');
      }
      if (Boolean(actual) !== next) {
        notify('开机自启状态未生效，请检查系统启动项设置或安全软件拦截。', true);
      } else {
        notify(actual ? '已开启开机自启' : '已关闭开机自启');
      }
    } catch (saveError) {
      if (mountedRef.current) setStatus('ready');
      notify(`开机自启设置失败：${String(saveError)}`, true);
    }
  }

  const busy = status === 'loading' || status === 'saving';
  const disabled = !desktop || status !== 'ready';
  const description = status === 'desktop-only'
    ? '仅在 easygit 桌面版中可用'
    : status === 'loading'
      ? '正在读取系统启动项状态…'
      : status === 'saving'
        ? (enabled ? '正在关闭开机自启…' : '正在开启开机自启…')
        : status === 'error'
          ? `无法读取系统启动项状态：${error}`
          : '开机登录系统后自动启动 easygit';

  return <button
    type="button"
    role="switch"
    className="settings-link settings-toggle"
    aria-checked={enabled}
    aria-busy={busy}
    disabled={disabled}
    onClick={() => { void toggle(); }}
  >
    {busy ? <IconLoader2 size={19} className="spin" aria-hidden="true" /> : <IconPower size={19} aria-hidden="true" />}
    <span>
      <strong>开机自启</strong>
      <small className={status === 'error' ? 'settings-toggle-error' : undefined}>{description}</small>
    </span>
    <span className={`settings-switch${enabled ? ' checked' : ''}`} aria-hidden="true">
      <span className="settings-switch-thumb" />
    </span>
  </button>;
}
