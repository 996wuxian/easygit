import { useEffect } from 'react';
import { IconArrowUpRight, IconBrandGithub, IconCheck, IconDownload, IconLoader2, IconRefresh } from '@tabler/icons-react';
import { APP_AUTHOR, APP_AUTHOR_URL, APP_DOWNLOAD_URL, APP_REPOSITORY_URL, APP_VERSION } from '../services/appInfo';
import type { useAppUpdates } from '../services/useAppUpdates';
import { Dialog } from './Dialog';
import './about.css';

export function AboutDialog({ updates, onClose }: { updates: ReturnType<typeof useAppUpdates>; onClose: () => void }) {
  const { status, info, readyVersion, progress, error, checkIfStale } = updates;
  useEffect(() => { void checkIfStale(); }, [checkIfStale]);
  const busy = status === 'checking' || status === 'downloading' || status === 'installing';
  const isReady = Boolean(info?.hasUpdate && readyVersion && readyVersion === info.latestVersion);
  const showInstall = Boolean(info?.hasUpdate && info.canInstall);
  const hasKnownSize = Boolean(progress && progress.totalBytes > 0);
  const percent = hasKnownSize && progress ? Math.min(99, Math.floor(progress.downloadedBytes / progress.totalBytes * 100)) : 0;
  const statusText = status === 'checking'
    ? '正在检查 GitHub 最新正式版本…'
    : status === 'current'
      ? '当前已是最新版本'
      : status === 'installing'
        ? `正在安装 v${info?.latestVersion ?? ''} 并重启…`
        : info?.hasUpdate
          ? `发现新版本 v${info.latestVersion}`
          : '自动检查更新，也可手动重新检查。';
  const installLabel = status === 'downloading'
    ? '正在下载…'
    : status === 'installing'
      ? '正在安装并重启…'
      : isReady
        ? (status === 'error' ? '重试安装' : '立即安装并重启')
        : (status === 'error' ? '重试更新' : '立即更新');

  return <Dialog title="关于与更新" className="about-dialog" onClose={onClose}>
    <div className="about-identity"><img src="/brand/esaygit-icon.png" alt="" /><div><h3>easygit <span>v{APP_VERSION}</span></h3><p>本地 Git 工作空间</p></div></div>
    <dl className="about-details">
      <div><dt>作者</dt><dd><button className="about-link" onClick={() => { void updates.openLink(APP_AUTHOR_URL); }}>{APP_AUTHOR}<IconArrowUpRight size={14} /></button></dd></div>
      <div><dt>仓库地址</dt><dd><button className="about-link mono" onClick={() => { void updates.openLink(APP_REPOSITORY_URL); }}>{APP_REPOSITORY_URL}<IconArrowUpRight size={14} /></button></dd></div>
      <div><dt>下载地址</dt><dd><button className="about-link mono" onClick={() => { void updates.openLink(APP_DOWNLOAD_URL); }}>{APP_DOWNLOAD_URL}<IconArrowUpRight size={14} /></button></dd></div>
    </dl>
    <section className="app-update-section" aria-label="版本更新">
      <div className="app-update-heading"><h3>版本更新</h3><button className="secondary-button" disabled={busy} onClick={() => { void updates.check(); }}>{status === 'checking' ? <IconLoader2 size={15} className="spin" /> : <IconRefresh size={15} />}{status === 'checking' ? '检查中…' : '检查更新'}</button></div>
      <div className="app-update-status-row"><p className={`app-update-status ${status === 'current' ? 'success-color' : ''}`} role="status">{status === 'current' && <IconCheck size={16} />}<span title={statusText}>{statusText}</span></p><button className="text-button" onClick={() => { void updates.openLink(info?.releaseUrl); }}><IconBrandGithub size={15} />前往 GitHub 下载</button></div>
      {info?.hasUpdate && !info.canInstall && <p className="app-update-hint">此版本暂无适合当前系统的自动更新包，可前往 GitHub 发布页查看。</p>}
      {info?.hasUpdate && info.canInstall && status === 'available' && <p className="app-update-hint">点击下方按钮将自动下载校验签名，并覆盖安装后重启 easygit。</p>}
      {status === 'downloading' && <div className="app-update-progress"><div><span>正在下载并校验更新包…</span>{hasKnownSize && <span>{percent}%</span>}</div>{hasKnownSize ? <progress aria-label="安装包下载进度" max={100} value={percent} /> : <progress aria-label="安装包下载进度" />}<small>下载完成后将自动安装并重启，关闭此窗口后下载会继续。</small></div>}
      {status === 'installing' && <div className="app-update-downloaded" role="status"><strong><IconLoader2 size={16} className="spin" />正在启动安装程序…</strong><small>应用将自动退出并完成覆盖安装，随后重新启动。</small></div>}
      {status === 'ready' && info && <div className="app-update-downloaded" role="status"><strong><IconCheck size={16} />更新包已就绪</strong><span>easygit v{info.latestVersion}</span><small>已校验签名，保存当前更改后点击下方按钮即可自动安装并重启。</small></div>}
      {error && <p className="app-update-error" role="alert">{error}</p>}
      {showInstall && <div className="app-update-actions"><button className="primary-button" disabled={busy} onClick={() => { void updates.install(); }}>{status === 'downloading' || status === 'installing' ? <IconLoader2 size={15} className="spin" /> : <IconDownload size={15} />}{installLabel}</button></div>}
    </section>
  </Dialog>;
}
