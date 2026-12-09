import { html } from '@codemirror/lang-html';
import { javascript } from '@codemirror/lang-javascript';
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { sourceReferenceAt } from './sourceReferences';

function inspect(file: string, source: string, language = html({ selfClosingTags: true })) {
  const state = EditorState.create({ doc: source, extensions: [language] });
  return (text: string) => sourceReferenceAt(file, state, source.indexOf(text) + 1);
}

describe('源码文件引用', () => {
  it('从 Vue script 解析省略后缀的本地 import、别名、导入绑定和 npm 包', () => {
    const at = inspect('src/pages/Page.vue', `<script setup lang="ts">
import config from '../utils/config';
import { Utils as tools } from '@/utils/imgutils';
import $ from 'jquery';
import type { Card } from './card-types';
import Widget from '@scope/library/widget';
const fake = "import another from './ignored'";
</script>`);
    expect(at('../utils/config')?.target).toContain('src/utils/config.js');
    expect(at('config from')?.target).toContain('src/utils/config.ts');
    expect(at('tools')?.target).toContain('src/utils/imgutils/index.js');
    expect(at('jquery')?.target).toEqual({ name: 'jquery', subpath: '' });
    expect(at('./card-types')?.target).toContain('src/pages/card-types.ts');
    expect(at('@scope/library/widget')?.target).toEqual({ name: '@scope/library', subpath: 'widget' });
    expect(at('./ignored')).toBeNull();
  });

  it('识别 JS/TS 的 re-export、静态动态导入和 JSX 图片 src', () => {
    const at = inspect('src/view.tsx', `export * from './other.ts';
const lazy = import('../lazy.js');
const view = <img src="./icon.png" />;`, javascript({ typescript: true, jsx: true }));
    expect(at('./other.ts')?.target).toEqual(['src/other.ts']);
    expect(at('../lazy.js')?.target).toEqual(['lazy.js']);
    expect(at('./icon.png')?.imageFiles).toEqual(['src/icon.png']);
  });

  it('识别静态图片路径，忽略注释、动态绑定、远程地址和越界路径', () => {
    const at = inspect('src/pages/Page.vue', `<template>
  <img src="../assets/联系人.png?width=90" />
  <img src="/public-icon.svg" />
  <img src="@/assets/%E5%9B%BE.webp" />
  <img :src="dynamic.png" />
  <img src="https://example.invalid/remote.png" />
  <img src="//example.invalid/protocol-relative.png" />
  <img src="../../../outside.png" />
  <img src="../../.git/internal.png" />
  <!-- <img src="comment.png" /> -->
</template>`);
    expect(at('../assets/联系人.png')?.imageFiles).toEqual(['src/assets/联系人.png']);
    expect(at('/public-icon.svg')?.imageFiles).toEqual(['public/public-icon.svg', 'public-icon.svg']);
    expect(at('@/assets/%E5')?.imageFiles).toEqual(['src/assets/图.webp']);
    for (const text of ['dynamic.png', 'https://', 'protocol-relative', '../../../outside.png', '.git/internal.png', 'comment.png']) {
      expect(at(text)).toBeNull();
    }
  });
});
