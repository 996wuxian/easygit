export function gitErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function formatStageError(error: unknown): string {
  const message = gitErrorMessage(error);
  const nestedRepository = message.match(/error:\s*['"]([^\r\n]+)['"] does not have a commit checked out/i);
  if (nestedRepository) {
    return `暂存失败：“${nestedRepository[1]}”是嵌套的 Git 仓库，尚未检出有效提交，无法加入当前仓库。请先在该目录中创建首次提交或检出已有提交；如果它应保持独立，请将该目录加入当前仓库的 .gitignore 后重试。`;
  }
  return `暂存失败：${message}`;
}

function formatRemoteNetworkError(message: string, prefix: string): string {
  const httpStatus = message.match(/(?:HTTP[^\r\n]*?\b|requested URL returned error:\s*)([45]\d{2})\b/i)?.[1];
  if (/could not resolve proxy/i.test(message)) return `${prefix}无法解析代理服务器地址。请检查代理设置。`;
  if (/could not resolve host|could not resolve hostname|name or service not known|getaddrinfo/i.test(message)) return `${prefix}无法解析远程服务器地址。请检查网络、DNS 或 VPN 连接。`;
  if (/host key verification failed/i.test(message)) return `${prefix}远程主机密钥验证失败。请先在终端确认一次 SSH 主机指纹，或检查 known_hosts 配置。`;
  if (/SSL certificate|certificate verify failed|server certificate verification failed|schannel:.*(?:certificate|trust)/i.test(message)) return `${prefix}远程服务器的安全证书验证失败。请检查系统时间，或联系管理员配置可信证书。`;
  if (httpStatus === '401' || /authentication failed|could not read username|terminal prompts disabled|permission denied \(publickey\)/i.test(message)) return `${prefix}身份验证失败。请检查账号、访问令牌或 SSH 密钥是否有效。`;
  if (httpStatus === '403' || /access denied/i.test(message)) return `${prefix}服务器拒绝访问。请确认账号具有此仓库的访问权限。`;
  if (httpStatus === '404' || /repository[^\r\n]*not found|does not appear to be a git repository/i.test(message)) return `${prefix}找不到远程仓库。请检查仓库地址及访问权限。`;
  if (/长时间无响应|无响应上限/.test(message)) return `${prefix}远程连接长时间无响应，已停止本次任务。请检查网络、VPN 节点或代理设置，稍后重试。`;
  if (/timed? out|timeout|超时/i.test(message)) return `${prefix}连接远程服务器超时。请检查网络、VPN 或代理设置，稍后重试。`;
  if (/failed to connect|couldn't connect|could not connect|connection refused|network is unreachable|no route to host|\boffline\b/i.test(message)) return `${prefix}无法连接远程 Git 服务器。请检查网络、VPN 或代理设置，并确认服务器可以访问。`;
  if (/connection reset|remote end hung up|unexpected disconnect|empty reply from server|broken pipe/i.test(message)) return `${prefix}与远程服务器的连接中断。请检查网络连接，稍后重试。`;
  if (httpStatus?.startsWith('5')) return `${prefix}远程服务器暂时异常。请稍后重试，或联系服务器管理员。`;
  if (/^(?:此仓库|当前分支|游离 HEAD|请|无法|未找到|仓库|已有)/.test(message)) return `${prefix}${message}`;
  return `${prefix}请检查远程仓库地址、网络连接及访问权限。可在“操作记录”中展开原始错误详情。`;
}

export function formatFetchError(error: unknown): string {
  return formatRemoteNetworkError(gitErrorMessage(error), '获取远程更新失败：');
}

export function formatPushError(error: unknown): string {
  const message = gitErrorMessage(error);
  if (/已取消推送/.test(message)) return '已取消推送';
  if (/non-fast-forward|fetch first|updates were rejected because the remote contains work|updates were rejected because the tip of your current branch is behind/i.test(message)) {
    return '推送被拒绝：远程仓库有新的提交，请先获取并拉取远程更新后再推送。';
  }
  if (/GH001|large files detected|exceeds GitHub's file size limit|exceeds the file size limit/i.test(message)) {
    return '推送被拒绝：包含超过远程仓库体积限制的大文件。可在“操作记录”中展开原始错误详情。';
  }
  if (/protected branch|GH006|pre-receive hook declined|\[remote rejected\]/i.test(message)) {
    return '推送被远程仓库拒绝：目标分支可能受保护或未通过远程检查。可在“操作记录”中展开原始错误详情。';
  }
  return formatRemoteNetworkError(message, '推送失败：');
}

/** Explain checkout blockers while keeping the affected paths visible. */
export function formatCheckoutError(error: unknown): string {
  const message = gitErrorMessage(error);
  const localChanges = message.match(/Your local changes to the following files would be overwritten by checkout:([\s\S]*?)(?:Please commit your changes or stash them before you (?:switch branches|checkout)\.|Aborting\b|$)/i);
  if (localChanges) {
    return `切换分支失败：以下文件有尚未提交的本地修改，切换分支会覆盖这些修改${formatFiles(localChanges[1])}。请先提交修改，或在“暂存架”面板中临时保存更改后再切换。`;
  }

  const untrackedFiles = message.match(/The following untracked working tree files would be overwritten by checkout:([\s\S]*?)(?:Please move or remove them before you (?:switch branches|checkout)\.|Aborting\b|$)/i);
  if (untrackedFiles) {
    return `切换分支失败：以下未跟踪的本地文件会被目标分支的文件覆盖${formatFiles(untrackedFiles[1])}。请先将这些文件移到仓库外备份，或在“暂存架”面板中勾选“包含未跟踪的新文件”并保存更改后再切换。`;
  }

  return message;
}

/** Explain pull blockers while keeping the affected paths visible. */
export function formatPullError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const localChanges = message.match(/Your local changes to the following files would be overwritten by merge:([\s\S]*?)(?:Please commit your changes or stash them before you merge\.|Aborting\b|$)/i);
  if (localChanges) {
    return `拉取失败：以下文件有尚未提交的本地修改，拉取更新会覆盖这些修改${formatFiles(localChanges[1])}。请先提交修改，或在“暂存架”面板中临时保存更改后再拉取。`;
  }

  const untrackedFiles = message.match(/The following untracked working tree files would be overwritten by merge:([\s\S]*?)(?:Please move or remove them before you merge\.|Aborting\b|$)/i);
  if (untrackedFiles) {
    return `拉取失败：以下未跟踪的本地文件会被远程文件覆盖${formatFiles(untrackedFiles[1])}。请先将这些文件移到仓库外备份，或在“暂存架”面板中勾选“包含未跟踪的新文件”并保存更改后再拉取。`;
  }

  return `拉取失败：${message}`;
}

function formatFiles(files: string): string {
  const paths = files.split(/\r?\n/).map(path => path.trim()).filter(Boolean);
  return paths.length ? `：${paths.join('、')}` : '';
}
