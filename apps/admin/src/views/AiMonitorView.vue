<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { getAiConversation, getAiConversations } from '../api';
import type { AiConversation, AiConversationDetail } from '../types';

const conversations = ref<AiConversation[]>([]);
const activeId = ref('');
const detail = ref<AiConversationDetail | null>(null);
const loading = ref(false);
const error = ref('');
const messagesEl = ref<HTMLElement | null>(null);
const stickBottom = ref(true);
let timer: number | undefined;

const active = computed(() => conversations.value.find((item) => item.id === activeId.value) || null);
const onlineCount = computed(() => conversations.value.filter((item) => item.online).length);

function onMessagesScroll() {
  const el = messagesEl.value;
  if (!el) return;
  stickBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
}

async function scrollToBottom(force = false) {
  await nextTick();
  if (!force && !stickBottom.value) return;
  const el = messagesEl.value;
  if (el) el.scrollTop = el.scrollHeight;
}

function clock(value?: string) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

async function loadList() {
  try {
    conversations.value = await getAiConversations();
    if (!activeId.value && conversations.value.length) activeId.value = conversations.value[0].id;
    if (activeId.value && !conversations.value.some((item) => item.id === activeId.value)) {
      activeId.value = conversations.value[0]?.id || '';
    }
    if (activeId.value) await loadDetail(activeId.value, true);
    error.value = '';
  } catch (err) {
    error.value = (err as Error).message;
  }
}

async function loadDetail(id: string, silent = false, forceBottom = false) {
  if (!silent) loading.value = true;
  try {
    detail.value = await getAiConversation(id);
    error.value = '';
    await scrollToBottom(forceBottom);
  } catch (err) {
    if (!silent) error.value = (err as Error).message;
  } finally {
    loading.value = false;
  }
}

async function select(id: string) {
  activeId.value = id;
  stickBottom.value = true;
  await loadDetail(id, false, true);
}

onMounted(async () => {
  await loadList();
  timer = window.setInterval(() => {
    if (!document.hidden) loadList();
  }, 3000);
});

onBeforeUnmount(() => {
  if (timer) window.clearInterval(timer);
});
</script>

<template>
  <section class="page">
    <header class="page-head">
      <div>
        <p class="eyebrow">AI MONITOR / 实时对话</p>
        <h1>AI 对话监控</h1>
        <p class="sub">实时查看用户与 AI 客服的对话。在线状态由用户打开 AI 客服时上报。</p>
      </div>
      <div class="head-stats">
        <span><i class="dot on"></i>{{ onlineCount }} 在线</span>
        <span><i class="dot off"></i>{{ conversations.length - onlineCount }} 离线</span>
      </div>
    </header>

    <p v-if="error" class="error">{{ error }}</p>

    <div class="monitor">
      <aside class="conversation-list">
        <div class="list-head">
          <strong>用户对话</strong>
          <span>{{ conversations.length }} 个</span>
        </div>
        <button
          v-for="item in conversations"
          :key="item.id"
          class="conversation"
          :class="{ active: item.id === activeId }"
          @click="select(item.id)"
        >
          <span class="avatar">
            <img v-if="item.avatar" :src="item.avatar" alt="" />
            <template v-else>{{ item.userName.slice(0, 1) }}</template>
            <i class="status-dot" :class="item.online ? 'on' : 'off'"></i>
          </span>
          <span class="conversation-copy">
            <span class="conversation-top">
              <strong>{{ item.userName }}</strong>
              <time>{{ clock(item.lastMessageAt) }}</time>
            </span>
            <span class="last">{{ item.lastMessage || '还没有消息' }}</span>
          </span>
        </button>
        <div v-if="!conversations.length" class="empty">还没有用户和 AI 对话</div>
      </aside>

      <section class="chat-panel">
        <div v-if="active" class="chat-head">
          <div class="chat-user">
            <span class="avatar large">
              <img v-if="active.avatar" :src="active.avatar" alt="" />
              <template v-else>{{ active.userName.slice(0, 1) }}</template>
            </span>
            <div>
              <strong>{{ active.userName }}</strong>
              <p>{{ active.online ? '在线 · 正在使用 AI 客服' : '离线 · 未打开 AI 客服' }}</p>
            </div>
          </div>
          <span class="count">{{ active.messageCount }} 条消息</span>
        </div>

        <div v-if="detail" ref="messagesEl" class="messages" @scroll="onMessagesScroll">
          <article v-for="message in detail.messages" :key="message.id" class="message" :class="message.role">
            <div class="bubble">
              <p>{{ message.content }}</p>
              <div v-if="message.citations?.length" class="citations">
                <span v-for="(citation, index) in message.citations" :key="`${message.id}-${citation.postId}-${index}`">
                  来源{{ index + 1 }} · {{ citation.author }} · {{ citation.title }}
                </span>
              </div>
            </div>
            <time>{{ clock(message.createdAt) }}</time>
          </article>
          <div v-if="!detail.messages.length" class="empty">这个对话还没有消息</div>
        </div>

        <div v-else-if="loading" class="empty">正在加载对话…</div>
        <div v-else class="empty">选择左侧用户查看完整对话</div>
      </section>
    </div>
  </section>
</template>

<style scoped>
.page { padding: 34px 38px 60px; }
.page-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 20px; margin-bottom: 24px; }
.eyebrow { margin: 0 0 8px; color: #b46e57; font-size: 11px; letter-spacing: .16em; font-weight: 700; }
h1 { margin: 0; font-size: 34px; letter-spacing: .02em; color: #1e3734; }
.sub { margin: 8px 0 0; color: #72817b; font-size: 13px; }
.head-stats { display: flex; gap: 18px; color: #60746d; font-size: 13px; white-space: nowrap; }
.head-stats span { display: inline-flex; align-items: center; gap: 7px; }
.dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; }
.dot.on { background: #22a06b; box-shadow: 0 0 0 4px rgba(34, 160, 107, .12); }
.dot.off { background: #d86b63; box-shadow: 0 0 0 4px rgba(216, 107, 99, .1); }
.error { padding: 12px 16px; background: #fff2ee; color: #b64737; border-radius: 12px; margin: 0 0 16px; }
.monitor { height: min(680px, calc(100vh - 290px)); min-height: 420px; display: grid; grid-template-columns: 300px minmax(0, 1fr); border: 1px solid #e7e1d8; border-radius: 20px; overflow: hidden; background: #fffdf9; box-shadow: 0 18px 50px rgba(42, 54, 48, .06); }
.conversation-list { border-right: 1px solid #eee8df; background: #faf7f1; overflow-y: auto; }
.list-head { display: flex; align-items: center; justify-content: space-between; padding: 18px 18px 12px; color: #47615a; font-size: 13px; }
.list-head span { color: #9aa69f; font-size: 12px; }
.conversation { width: 100%; border: 0; background: transparent; display: flex; gap: 11px; text-align: left; padding: 13px 16px; cursor: pointer; border-left: 3px solid transparent; }
.conversation:hover { background: #f3efe7; }
.conversation.active { background: #fff; border-left-color: #b46e57; }
.avatar { width: 38px; height: 38px; flex: 0 0 38px; position: relative; border-radius: 50%; background: #eadfce; color: #8a604c; display: inline-flex; align-items: center; justify-content: center; font-weight: 700; }
.avatar img { width: 100%; height: 100%; border-radius: 50%; object-fit: cover; }
.avatar.large { width: 44px; height: 44px; flex-basis: 44px; }
.status-dot { position: absolute; right: -1px; bottom: 0; width: 9px; height: 9px; border: 2px solid #fff; border-radius: 50%; }
.status-dot.on { background: #22a06b; }
.status-dot.off { background: #d86b63; }
.conversation-copy { min-width: 0; flex: 1; }
.conversation-top { display: flex; justify-content: space-between; gap: 8px; align-items: baseline; }
.conversation-top strong { color: #2f4740; font-size: 13px; }
.conversation-top time { color: #9ba69f; font-size: 10px; white-space: nowrap; }
.last { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: #8b9890; font-size: 12px; margin-top: 5px; }
.chat-panel { display: flex; flex-direction: column; min-width: 0; min-height: 0; height: 100%; overflow: hidden; background: #fffdf9; }
.chat-head { flex: 0 0 auto; display: flex; justify-content: space-between; align-items: center; padding: 16px 22px; border-bottom: 1px solid #eee8df; }
.chat-user { display: flex; align-items: center; gap: 11px; }
.chat-user strong { color: #2f4740; font-size: 14px; }
.chat-user p { margin: 3px 0 0; color: #8a9892; font-size: 11px; }
.count { color: #9aa69f; font-size: 12px; }
.messages { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 22px; display: flex; flex-direction: column; gap: 14px; }
.message { flex: 0 0 auto; max-width: 78%; display: flex; flex-direction: column; gap: 5px; }
.message.user { align-self: flex-end; align-items: flex-end; }
.message.assistant { align-self: flex-start; }
.bubble { padding: 11px 14px; border-radius: 14px; font-size: 13px; line-height: 1.75; color: #354a43; background: #f5f1e9; border: 1px solid #eee7db; }
.message.user .bubble { background: #e8f2ed; border-color: #d8e8df; }
.bubble p { margin: 0; white-space: pre-wrap; word-break: break-word; }
.message time { font-size: 10px; color: #a7b0aa; }
.citations { display: flex; flex-direction: column; gap: 4px; margin-top: 9px; padding-top: 8px; border-top: 1px dashed #ddd5c8; color: #8c7562; font-size: 10px; }
.empty { padding: 30px 20px; text-align: center; color: #a0aaa4; font-size: 13px; }
@media (max-width: 900px) { .monitor { grid-template-columns: 240px minmax(0, 1fr); } .page { padding: 24px 20px; } }
</style>
