import { useState } from 'react';
import { IconDeviceFloppy, IconHistory, IconFileCode, IconPhoto, IconRefresh, IconX } from '@tabler/icons-react';
import type { RepositorySnapshot } from '../../services/git';
import type { FilePosition, ProjectLineEnding } from '../../services/project';
import { Dialog } from '../Dialog';
import { FileHistory } from './FileHistory';
import { FileTree } from './FileTree';
import { FileContent } from './FileContent';
import { imageSizeLabel } from './imagePreview';
import { isFileDirty, type FileEditor } from './useFileEditor';
import type { FileActionsProps } from './useFileActions';
import './files.css';

function lineEndingLabel(lineEnding: ProjectLineEnding) {
  return lineEnding === 'mixed' ? '混合换行' : lineEnding.toUpperCase();
}

export function FileEditorDialog({ editor, snapshot, busy, refreshKey, onOpen, onResolveConflict, onDelete, onPaste, notify, standalone = false }: {
  editor: FileEditor; snapshot: RepositorySnapshot; busy: boolean; refreshKey: string; standalone?: boolean;
  onOpen: (file: string, position?: FilePosition) => void; onResolveConflict: (file: string) => void;
} & FileActionsProps) {
  const [historyFile, setHistoryFile] = useState<string | null>(null);
  const doc = editor.document;
  const image = doc?.original.image;
  const readOnlyDoc = Boolean(doc?.original.readOnly);
  const editable = Boolean(doc && doc.original.content !== null && !readOnlyDoc);
  const conflicted = Boolean(doc && snapshot.files.some(file => file.path === doc.file && file.conflicted));
  const canSave = editable && editor.dirty && !editor.saving && !editor.loading && !editor.external && !busy && !conflicted;
  const openFiles = editor.documents.length > 0 && <section className="editor-open-files" aria-labelledby="editor-open-files-heading">
    <h3 id="editor-open-files-heading">已打开文件</h3>
    <ul>
      {editor.documents.map(item => <li key={item.file} className={item.file === doc?.file ? 'selected' : undefined}>
        <button type="button" className="editor-open-file" title={item.file} aria-label={`切换到 ${item.file}${isFileDirty(item) ? '，未保存' : ''}`} aria-current={item.file === doc?.file ? 'true' : undefined} disabled={editor.saving} onClick={() => { void editor.open(item.file); }}>
          <IconFileCode size={15} /><span>{item.file.split('/').at(-1)}</span>{isFileDirty(item) && <i aria-hidden="true" />}
        </button>
        <button type="button" className="editor-close-file" title="关闭文件" aria-label={`关闭文件 ${item.file}`} disabled={editor.saving} onClick={() => { void editor.closeFile(item.file); }}><IconX size={14} /></button>
      </li>)}
    </ul>
  </section>;
  const layout = <>
    {historyFile && <FileHistory snapshot={snapshot} file={historyFile} onBack={() => setHistoryFile(null)}
      dirty={editor.documents.some(item => item.file === historyFile && isFileDirty(item))} />}
    <div className="file-editor-layout" hidden={!!historyFile} style={historyFile ? { display: 'none' } : undefined}>
        <aside className="file-editor-sidebar"><FileTree key={snapshot.path} repository={snapshot.path} files={snapshot.files} refreshKey={refreshKey} revision={snapshot.revision} selected={doc?.file} onOpen={onOpen} onHistory={setHistoryFile} busy={busy} onDelete={onDelete} onPaste={onPaste} notify={notify} belowSearch={openFiles} /></aside>
        <section className="file-editor-main" aria-label="文件内容">
          <div className="file-editor-toolbar">{image ? <IconPhoto size={17} /> : <IconFileCode size={17} />}<span className="editor-file-path" title={doc?.file}>{doc?.file ?? '读取文件'}</span>{editor.dirty && <span className="editor-dirty">未保存</span>}<button className="text-button" disabled={editor.saving || editor.loading || !doc} onClick={() => doc && setHistoryFile(doc.file)} title="查看文件历史"><IconHistory size={15} />文件历史</button><button className="text-button" disabled={editor.saving || editor.loading || !doc} onClick={editor.reload} title="重新读取磁盘内容"><IconRefresh size={15} />重新读取</button>{editable && <button className="primary-button" disabled={!canSave} onClick={() => { void editor.save(); }}><IconDeviceFloppy size={16} />{editor.saving ? '正在保存' : '保存'}<kbd>Ctrl S</kbd></button>}</div>
          {editor.external && <div className="editor-notice" role="alert">磁盘文件已变化，草稿已保留。请复制需要的内容后重新读取，再核对修改。</div>}
          {editor.error && <div className="editor-notice error-color" role="alert">{editor.error}</div>}
          {conflicted && <div className="editor-notice">此文件存在合并冲突。<button className="text-button" onClick={() => onResolveConflict(doc!.file)}>打开冲突解决工具</button></div>}
          {doc && doc.original.content !== null && readOnlyDoc && doc.original.reason && <div className="editor-notice">{doc.original.reason}</div>}
          {editor.loading && <div className="editor-notice" role="status">正在读取文件内容…</div>}
          {!doc && !editor.loading && <div className="files-message">请选择项目中的文件。</div>}
          {editor.documents.map(item => {
            const active = item.key === doc?.key;
            return <div key={item.key} className="file-editor-document" hidden={!active}>
              <FileContent doc={item} blameHead={active && !historyFile && !editor.confirming && !editor.loading ? snapshot.head : undefined} readOnly={!active || editor.saving || busy || conflicted || Boolean(item.original.readOnly)}
                onChange={draft => editor.change(draft, item.key)} onSave={() => { if (active && canSave) void editor.save(); }}
                onFollow={reference => { void editor.openRelated(reference, item.key, onOpen); }} notify={notify} />
            </div>;
          })}
          <footer className="file-editor-footer"><span>{image ? `${image.mime === 'image/svg+xml' ? 'SVG' : image.mime.split('/')[1].toUpperCase()} · ${imageSizeLabel(image.size)}` : doc ? (doc.original.content !== null ? `${doc.original.bom ? 'UTF-8 BOM' : 'UTF-8'} · ${lineEndingLabel(doc.original.lineEnding)}` : '只读文件') : '工作区文件'}</span>
            {doc?.original.content && !image && <span>悬停或点击行号查看作者</span>}
            {doc && /\.(vue|html?|[cm]?[jt]s|[jt]sx)$/i.test(doc.file) && doc.original.content !== null && <span>Ctrl + 单击跳转文件引用</span>}<span>{editor.dirty ? '修改尚未写入磁盘' : image && doc?.original.content === null ? (doc.original.reason ?? '图片仅供预览') : readOnlyDoc && doc?.original.content !== null ? '仅供只读查看，请使用外部编辑器修改' : '保存后可在工作区查看差异并暂存'}</span></footer>
        </section>
  </div></>;
  return <>
    {standalone
      ? <main className="file-editor-window" aria-label="项目文件编辑器" inert={editor.confirming}>{layout}</main>
      : <Dialog title="项目文件编辑器" className="file-editor-dialog" onClose={() => { if (historyFile) setHistoryFile(null); else void editor.close(); }}>{layout}</Dialog>}
    {editor.confirming && <Dialog title="文件尚未保存" onClose={() => { void editor.decide('cancel'); }}>
      <p className="dialog-description"><code>{doc?.file}</code> 有未保存的修改，如何处理？</p>
      {editor.error && <p className="error-color" role="alert">{editor.error}</p>}
      {editor.external && <p className="dialog-description">磁盘内容已变化，请取消后核对草稿与磁盘内容。</p>}
      <div className="dialog-action-row"><button className="text-button" disabled={editor.saving} onClick={() => { void editor.decide('cancel'); }}>取消</button><button className="text-button" disabled={editor.saving} onClick={() => { void editor.decide('discard'); }}>放弃修改</button><button className="primary-button" disabled={editor.saving || editor.external || conflicted || busy} onClick={() => { void editor.decide('save'); }}>保存并继续</button></div>
    </Dialog>}
  </>;
}
