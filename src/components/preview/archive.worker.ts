import { Archive } from 'libarchive.js';

self.onmessage = async ({ data }: MessageEvent<File>) => {
  try {
    const archive = await Archive.open(data);
    const files = await archive.getFilesArray();
    const lines = files.slice(0, 5000).map(({ path, file }) => path + (file.name ?? file));
    await archive.close();
    self.postMessage({ title: files.length + ' 个条目' + (files.length > 5000 ? ' · 仅列出前 5000 项' : ''), lines });
  } catch {
    self.postMessage({ error: '无法读取压缩包，请检查文件格式或密码。' });
  }
};
