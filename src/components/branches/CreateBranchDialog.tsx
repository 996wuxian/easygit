import { useId, useState } from 'react';
import { IconGitBranch, IconLoader2 } from '@tabler/icons-react';
import { Dialog } from '../Dialog';
import { SelectMenu } from '../SelectMenu';
import './branches.css';

const prefixes = ['', 'feature-', 'fix-', 'feat-', 'hotfix-', 'refactor-', 'docs-', 'chore-', 'test-']
  .map(value => ({ value, label: value || '无', icon: null }));

export function CreateBranchDialog({ base, busy, onClose, onCreate }: {
  base: string; busy: boolean; onClose: () => void; onCreate: (name: string) => Promise<boolean>;
}) {
  const [prefix, setPrefix] = useState('');
  const [input, setInput] = useState('');
  const nameId = useId();
  const hintId = useId();
  const typed = input.trim();
  const name = typed.startsWith(prefix) ? typed : prefix + typed;
  const hasName = name !== prefix;
  const canCreate = !busy && hasName;

  return <Dialog title="创建本地分支" className="create-branch-dialog" onClose={() => { if (!busy) onClose(); }}>
    <form onSubmit={event => {
      event.preventDefault();
      if (canCreate) void onCreate(name).then(created => { if (created) onClose(); });
    }}>
      <p className="dialog-description">从 <code>{base || '当前提交'}</code> 创建并切换到新分支。</p>
      <div className="create-branch-fields">
        <div>
          <span className="field-label">分支前缀</span>
          <SelectMenu label="分支前缀" listLabel="选择分支前缀" options={prefixes}
            value={prefix} onChange={busy ? undefined : setPrefix} />
        </div>
        <div>
          <label className="field-label" htmlFor={nameId}>新分支名称</label>
          <input id={nameId} className="text-field mono" value={input} onChange={event => setInput(event.target.value)}
            placeholder={prefix ? '例如 login' : '例如 feature-login'} aria-describedby={hintId}
            disabled={busy} autoFocus spellCheck={false} />
        </div>
      </div>
      <p className="field-help create-branch-name-preview" id={hintId}>
        {prefix && hasName ? <>将创建 <code>{name}</code></> : '输入新的本地分支名，不能与现有分支重名。'}
      </p>
      <div className="dialog-action-row">
        <button className="text-button" type="button" disabled={busy} onClick={onClose}>取消</button>
        <button className="primary-button" type="submit" disabled={!canCreate}>
          {busy ? <IconLoader2 size={16} className="spin" /> : <IconGitBranch size={16} />}创建并切换
        </button>
      </div>
    </form>
  </Dialog>;
}
