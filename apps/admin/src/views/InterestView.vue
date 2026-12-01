<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { getInterestHookDetail, getInterestHooks } from '../api';
import type { InterestHook, InterestHookContent, InterestHookDetail } from '../types';

const hooks = ref<InterestHook[]>([]);
const detail = ref<InterestHookDetail | null>(null);
const selectedHookId = ref('');
const selectedContent = ref<InterestHookContent | null>(null);
const loading = ref(false);
const detailLoading = ref(false);
const error = ref('');

const selectedHook = computed(() => hooks.value.find((item) => item.id === selectedHookId.value) || null);

function initial(name: string) {
  return (name || '同').slice(0, 1);
}

function clock(value?: string) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getMonth() + 1}月${date.getDate()}日 ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function statusLabel(status: string) {
  return ({ published: '已发布', pending: '待审核', rejected: '未通过', hidden: '已隐藏' } as Record<string, string>)[status] || status;
}

function isVideo(item: { kind?: string; url: string }) {
  return item.kind === 'video' || /\.(mp4|mov)(\?|$)/i.test(item.url || '');
}

async function loadHooks() {
  loading.value = true;
  error.value = '';
  try {
    hooks.value = await getInterestHooks();
    if (selectedHookId.value && !hooks.value.some((item) => item.id === selectedHookId.value)) {
      selectedHookId.value = '';
    }
    if (!selectedHookId.value && hooks.value.length) {
      await selectHook(hooks.value[0]);
    } else if (selectedHookId.value) {
      await loadDetail(selectedHookId.value);
    }
  } catch (reason) {
    error.value = (reason as Error).message;
  } finally {
    loading.value = false;
  }
}

async function selectHook(hook: InterestHook) {
  selectedHookId.value = hook.id;
  selectedContent.value = null;
  await loadDetail(hook.id);
}

async function loadDetail(hookId: string) {
  detailLoading.value = true;
  try {
    detail.value = await getInterestHookDetail(hookId);
    selectedContent.value = detail.value.contents[0] || null;
  } catch (reason) {
    error.value = (reason as Error).message;
    detail.value = null;
  } finally {
    detailLoading.value = false;
  }
}

onMounted(loadHooks);
</script>

<template>
  <section class="interest-view">
    <header class="interest-head">
      <div>
        <p class="eyebrow">INTEREST SIGNALS</p>
        <h1>兴趣抓取</h1>
        <p class="sub">AI 从已审核内容中提炼的校园兴趣勾子。一个内容可对应多个勾子，勾子可跨内容复用。</p>
      </div>
      <button class="refresh" :disabled="loading" @click="loadHooks">{{ loading ? '刷新中…' : '刷新数据' }}</button>
    </header>

    <div v-if="error" class="error-banner">{{ error }}</div>

    <div class="interest-layout">
      <aside class="hook-panel">
        <div class="panel-head">
          <span>勾子排行</span>
          <span class="panel-count">{{ hooks.length }}</span>
        </div>
        <div v-if="loading && !hooks.length" class="panel-empty">正在读取…</div>
        <div v-else-if="!hooks.length" class="panel-empty">还没有勾子<br /><span>发布内容后 AI 会自动提炼</span></div>
        <div v-else class="hook-list">
          <button
            v-for="hook in hooks"
            :key="hook.id"
            class="hook-row"
            :class="{ active: hook.id === selectedHookId }"
            @click="selectHook(hook)"
          >
            <span class="hook-rank" :class="{ top: hook.rank <= 3 }">{{ String(hook.rank).padStart(2, '0') }}</span>
            <span class="hook-name">{{ hook.label }}</span>
            <span class="hook-count">{{ hook.count }}</span>
          </button>
        </div>
      </aside>

      <section class="content-panel">
        <div class="panel-head">
          <span>{{ selectedHook ? `#${selectedHook.label}` : '关联内容' }}</span>
          <span class="panel-count">{{ detail?.contents.length || 0 }} 条</span>
        </div>
        <div v-if="detailLoading" class="panel-empty">正在读取内容…</div>
        <div v-else-if="!detail?.contents.length" class="panel-empty">这个勾子还没有关联内容</div>
        <div v-else class="content-list">
          <button
            v-for="item in detail.contents"
            :key="`${item.targetType}-${item.targetId}`"
            class="content-row"
            :class="{ active: selectedContent?.targetId === item.targetId && selectedContent?.targetType === item.targetType }"
            @click="selectedContent = item"
          >
            <span class="author-avatar">
              <img v-if="item.authorAvatar" :src="item.authorAvatar" alt="" />
              <span v-else>{{ initial(item.authorName) }}</span>
            </span>
            <span class="content-main">
              <span class="content-top">
                <strong>{{ item.authorName }}</strong>
                <em>{{ clock(item.createdAt) }}</em>
              </span>
              <span class="content-snippet">{{ item.snippet || '（无文字内容）' }}</span>
              <span class="content-meta">
                <span>{{ item.targetType === 'comment' ? '评论' : '帖子' }}</span>
                <span>{{ statusLabel(item.status) }}</span>
                <span>热度 {{ Math.round(item.heatScore) }}</span>
              </span>
            </span>
          </button>
        </div>
      </section>

      <aside class="detail-panel">
        <template v-if="selectedContent">
          <div class="detail-head">
            <div class="detail-author">
              <span class="author-avatar large">
                <img v-if="selectedContent.authorAvatar" :src="selectedContent.authorAvatar" alt="" />
                <span v-else>{{ initial(selectedContent.authorName) }}</span>
              </span>
              <div>
                <strong>{{ selectedContent.authorName }}</strong>
                <p>{{ selectedContent.targetType === 'comment' ? '评论' : '帖子' }} · {{ statusLabel(selectedContent.status) }} · {{ clock(selectedContent.createdAt) }}</p>
              </div>
            </div>
            <span class="heat-pill">热度 {{ Math.round(selectedContent.heatScore) }}</span>
          </div>

          <div v-if="selectedContent.contextText" class="context-box">
            <span>所属帖子</span>
            <p>{{ selectedContent.contextText }}</p>
          </div>

          <div class="detail-text">{{ selectedContent.text }}</div>

          <div v-if="selectedContent.media?.length" class="detail-media">
            <template v-for="(media, index) in selectedContent.media" :key="`${media.url}-${index}`">
              <video v-if="isVideo(media)" :src="media.url" controls playsinline preload="metadata" />
              <a v-else :href="media.url" target="_blank" rel="noreferrer">
                <img :src="media.url" alt="" loading="lazy" />
              </a>
            </template>
          </div>

          <dl class="detail-facts">
            <div><dt>内容 ID</dt><dd>{{ selectedContent.targetId }}</dd></div>
            <div><dt>关联勾子</dt><dd>{{ selectedHook?.label }}</dd></div>
          </dl>
        </template>
        <div v-else class="detail-empty">
          <span>⌖</span>
          <p>从中间列表选择一条内容<br />这里会显示完整正文和配图</p>
        </div>
      </aside>
    </div>
  </section>
</template>

<style scoped>
.interest-view { padding: 34px 38px 54px; min-height: 100vh; background: #f7f4ee; color: #29322c; }
.interest-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 24px; margin-bottom: 26px; }
.eyebrow { margin: 0 0 8px; font-size: 11px; letter-spacing: .2em; color: #8d9b8e; }
h1 { margin: 0; font-size: 34px; font-weight: 600; letter-spacing: -.03em; }
.sub { margin: 10px 0 0; max-width: 640px; color: #7a8279; font-size: 13px; line-height: 1.7; }
.refresh { border: 1px solid #d8d2c4; background: #fffdf8; color: #4b5b4e; border-radius: 999px; padding: 9px 18px; font-size: 12px; cursor: pointer; }
.refresh:disabled { opacity: .55; cursor: wait; }
.error-banner { margin-bottom: 16px; border: 1px solid #e5c3b7; background: #fff3ee; color: #a34d35; padding: 11px 14px; border-radius: 10px; font-size: 13px; }
.interest-layout { display: grid; grid-template-columns: 260px minmax(300px, 1fr) minmax(340px, 1.2fr); gap: 16px; align-items: start; }
.hook-panel, .content-panel, .detail-panel { background: #fffdf8; border: 1px solid #ebe5d9; border-radius: 18px; min-height: 560px; overflow: hidden; }
.panel-head { height: 58px; display: flex; align-items: center; justify-content: space-between; padding: 0 18px; border-bottom: 1px solid #f0ebe1; font-size: 13px; font-weight: 600; color: #3b463d; letter-spacing: .04em; }
.panel-count { font-size: 12px; font-weight: 400; color: #9b9a8c; }
.panel-empty { padding: 54px 24px; text-align: center; color: #9a9b8f; font-size: 13px; line-height: 1.9; }
.panel-empty span { font-size: 8px; letter-spacing: .1em; color: #b9b4a6; }
.hook-list { padding: 10px; max-height: 620px; overflow-y: auto; }
.hook-row { width: 100%; display: flex; align-items: center; gap: 11px; border: 0; background: transparent; border-radius: 12px; padding: 11px 10px; text-align: left; cursor: pointer; color: #3e4a40; }
.hook-row:hover { background: #f7f3e9; }
.hook-row.active { background: #eef1e8; }
.hook-rank { width: 24px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: #b6ac97; }
.hook-rank.top { color: #bd7d43; font-weight: 700; }
.hook-name { flex: 1; font-size: 14px; }
.hook-count { min-width: 28px; text-align: right; border-radius: 999px; background: #f4eee2; color: #917d5d; font-size: 11px; padding: 3px 7px; }
.content-list { padding: 8px; max-height: 620px; overflow-y: auto; }
.content-row { width: 100%; display: flex; gap: 12px; align-items: flex-start; border: 0; background: transparent; border-radius: 13px; padding: 13px 11px; text-align: left; cursor: pointer; }
.content-row:hover { background: #f9f5ed; }
.content-row.active { background: #f0f2e9; }
.author-avatar { flex: 0 0 34px; width: 34px; height: 34px; border-radius: 50%; overflow: hidden; display: inline-flex; align-items: center; justify-content: center; background: #e7eadf; color: #6b7a65; font-size: 13px; font-weight: 600; }
.author-avatar img { width: 100%; height: 100%; object-fit: cover; }
.author-avatar.large { width: 42px; height: 42px; flex-basis: 42px; font-size: 15px; }
.content-main { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 5px; }
.content-top { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }
.content-top strong { font-size: 13px; font-weight: 600; }
.content-top em { font-style: normal; font-size: 10px; color: #aaa696; white-space: nowrap; }
.content-snippet { color: #737b71; font-size: 12px; line-height: 1.55; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.content-meta { display: flex; gap: 9px; color: #aaa796; font-size: 10px; }
.detail-panel { padding: 22px; }
.detail-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; padding-bottom: 18px; border-bottom: 1px solid #f0ebe1; }
.detail-author { display: flex; gap: 12px; align-items: center; }
.detail-author strong { font-size: 14px; }
.detail-author p { margin: 4px 0 0; color: #969a8c; font-size: 11px; }
.heat-pill { border: 1px solid #e4d7bf; color: #9b7450; border-radius: 999px; padding: 5px 10px; font-size: 11px; white-space: nowrap; }
.context-box { margin-top: 18px; background: #f8f4ea; border-radius: 12px; padding: 12px 14px; }
.context-box span { font-size: 10px; letter-spacing: .12em; color: #a49a86; }
.context-box p { margin: 6px 0 0; font-size: 12px; color: #757b6f; line-height: 1.7; }
.detail-text { margin-top: 18px; white-space: pre-wrap; word-break: break-word; font-size: 15px; line-height: 1.85; color: #303a32; }
.detail-media { margin-top: 18px; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.detail-media img, .detail-media video { width: 100%; aspect-ratio: 4 / 3; object-fit: cover; border-radius: 10px; background: #20251f; display: block; }
.detail-facts { margin: 22px 0 0; padding-top: 16px; border-top: 1px solid #f0ebe1; display: flex; flex-direction: column; gap: 9px; }
.detail-facts div { display: flex; justify-content: space-between; gap: 20px; font-size: 11px; }
.detail-facts dt { color: #a4a08f; }
.detail-facts dd { margin: 0; color: #6f7569; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; word-break: break-all; text-align: right; }
.detail-empty { min-height: 500px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px; color: #9fa191; text-align: center; font-size: 12px; line-height: 1.9; }
.detail-empty span { font-size: 34px; color: #d6cbb7; }
@media (max-width: 1180px) {
  .interest-layout { grid-template-columns: 230px 1fr; }
  .detail-panel { grid-column: 1 / -1; min-height: 0; }
  .detail-empty { min-height: 180px; }
}
@media (max-width: 760px) {
  .interest-view { padding: 22px 16px; }
  .interest-head { align-items: flex-start; flex-direction: column; }
  .interest-layout { grid-template-columns: 1fr; }
  .hook-panel, .content-panel { min-height: 0; }
  .hook-list, .content-list { max-height: 300px; }
}
</style>
