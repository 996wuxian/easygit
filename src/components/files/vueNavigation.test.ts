import { describe, expect, it } from 'vitest';
import { vueComponentLinks } from './vueNavigation';

describe('Vue 组件跳转', () => {
  it('解析 Options API 的组件别名、标签和 import 路径', () => {
    const source = `
<template>
  <aside-nav></aside-nav>
  <TagNav />
  <outside-nav />
  <!-- <aside-nav /> -->
</template>
<script>
import Aside from '@/components/layout/aside'
import TagNav from '../Tag.vue'
import OutsideNav from './Outside.vue'
export default {
  components: { 'aside-nav': Aside, TagNav },
}
</script>`;
    const links = vueComponentLinks('src/pages/sub/Page.vue', source);
    const targets = (text: string) => links.filter(link => source.slice(link.from, link.to) === text).map(link => link.files);
    const asideFiles = ['src/components/layout/aside.vue', 'src/components/layout/aside/index.vue'];
    expect(targets('aside-nav')).toEqual([asideFiles, asideFiles]);
    expect(targets('@/components/layout/aside')).toEqual([asideFiles]);
    expect(targets('TagNav')).toEqual([['src/pages/Tag.vue'], ['src/pages/Tag.vue']]);
    expect(targets('outside-nav')).toEqual([]);
  });

  it('解析 script setup 和同目录路径，忽略包、绝对路径以及越出项目的引用', () => {
    const source = `
<script setup lang="ts">
import UserCard from './cards/UserCard'
import PackageCard from 'some-library'
import AbsoluteCard from '/outside/Card.vue'
import OutsideCard from '../../outside/Card.vue'
import type CardType from './CardType.vue'
</script>
<template>
  <user-card />
  <PackageCard />
  <AbsoluteCard />
  <OutsideCard />
  <CardType />
</template>`;
    const links = vueComponentLinks('src/Page.vue', source);
    expect(links.map(link => source.slice(link.from, link.to))).toEqual(['./cards/UserCard', 'UserCard', 'user-card']);
    expect(links.at(-1)?.files).toEqual(['src/cards/UserCard.vue', 'src/cards/UserCard/index.vue']);
  });
});
