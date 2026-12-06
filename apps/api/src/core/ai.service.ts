import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { createPool, type Pool } from 'mysql2/promise';
import { randomUUID } from 'node:crypto';
import type { AiCitation, AiConversationDetail, AiConversationView, AiMessageView, Post, User } from '../types';
import { AI_PERSONAS } from './store';
import { StoreService } from './store.service';
import { DeepSeekService } from './deepseek.service';
import { EmbeddingService } from './embedding.service';

interface AiChunk {
  id: string;
  postId: string;
  text: string;
  embedding: number[];
  author: string;
  anonymity: boolean;
  media: string[];
  hooks?: string[];
  createdAt: string;
}

interface AiSearchCacheEntry {
  chunks: AiChunk[];
  at: number;
}

interface AiConversation {
  id: string;
  userId: string;
  userName: string;
  avatar: string;
  lastMessageAt: string;
  createdAt: string;
}

interface AiMessage {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant';
  content: string;
  citations: AiCitation[];
  createdAt: string;
}

interface AiState {
  chunks: AiChunk[];
  conversations: AiConversation[];
  messages: AiMessage[];
}

const EMPTY_STATE: AiState = { chunks: [], conversations: [], messages: [] };
const MAX_CHUNKS_PER_POST = 8;
const MAX_MESSAGES_PER_CONVERSATION = 200;
const MAX_MESSAGES_TOTAL = 5000;
const SEARCH_CACHE_TTL = 1000 * 60 * 2;
const MAX_SEARCH_CACHE = 200;

@Injectable()
export class AiService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AiService.name);
  private pool: Pool | null = null;
  private state: AiState = { chunks: [], conversations: [], messages: [] };
  private persistTimer: NodeJS.Timeout | null = null;
  private readonly online = new Map<string, { online: boolean; at: number }>();
  private readonly searchCache = new Map<string, AiSearchCacheEntry>();
  private readonly indexing = new Set<string>();
  private readonly commenting = new Set<string>();
  private readonly replying = new Set<string>();
  private bootTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly store: StoreService,
    private readonly deepseek: DeepSeekService,
    private readonly embeddings: EmbeddingService
  ) {}

  async onModuleInit(): Promise<void> {
    this.store.ensureAiUsers();
    await this.initPersistence();
    const before = this.state.chunks.length;
    this.state.chunks = this.state.chunks.filter((chunk) => {
      const post = this.store.getPostRecord(chunk.postId);
      return Boolean(post && post.status === 'published');
    });
    // Older chunks were indexed before interest hooks were added to the
    // knowledge base. Keep their vectors, but attach the current hooks and
    // append the labels so keyword/hook retrieval can still see them.
    for (const chunk of this.state.chunks) {
      const labels = this.store.getInterestHookLabelsForPost(chunk.postId);
      if (labels.length && !chunk.text.includes('[兴趣勾子]')) {
        chunk.text += `\n[兴趣勾子] ${labels.join('、')}`;
      }
      chunk.hooks = labels;
    }
    if (this.state.chunks.length !== before) this.schedulePersist();
    this.bootTimer = setTimeout(() => {
      this.backfill().catch((error) => this.logger.warn(`AI 回填失败: ${(error as Error).message}`));
    }, 2500);
    if (this.bootTimer.unref) this.bootTimer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.bootTimer) clearTimeout(this.bootTimer);
    if (this.persistTimer) clearTimeout(this.persistTimer);
    await this.flush();
  }

  private async initPersistence(): Promise<void> {
    const mode = process.env.DATA_MODE || 'file';
    if (mode === 'memory') return;
    try {
      this.pool = createPool({
        host: process.env.MYSQL_HOST || '127.0.0.1',
        port: Number(process.env.MYSQL_PORT || 3306),
        user: process.env.MYSQL_USER || 'campus',
        password: process.env.MYSQL_PASSWORD || '',
        database: process.env.MYSQL_DATABASE || 'campus',
        waitForConnections: true,
        connectionLimit: 2,
        timezone: 'Z',
        charset: 'utf8mb4'
      });
      await this.pool.query(
        'CREATE TABLE IF NOT EXISTS ai_state (id VARCHAR(32) PRIMARY KEY, payload LONGTEXT NOT NULL, updated_at DATETIME NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'
      );
      const [rows] = await this.pool.query('SELECT payload FROM ai_state WHERE id = ? LIMIT 1', ['main']);
      const payload = (rows as Array<{ payload?: string }>)[0]?.payload;
      if (payload) {
        const parsed = JSON.parse(payload) as Partial<AiState>;
        this.state = {
          chunks: Array.isArray(parsed.chunks) ? parsed.chunks : [],
          conversations: Array.isArray(parsed.conversations) ? parsed.conversations : [],
          messages: Array.isArray(parsed.messages) ? parsed.messages.slice(-MAX_MESSAGES_TOTAL) : []
        };
      }
    } catch (error) {
      this.pool = null;
      this.logger.warn(`AI 持久化不可用，使用内存模式: ${(error as Error).message}`);
    }
  }

  private schedulePersist(): void {
    if (!this.pool || this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.flush().catch((error) => this.logger.warn(`AI 保存失败: ${(error as Error).message}`));
    }, 250);
    if (this.persistTimer.unref) this.persistTimer.unref();
  }

  private async flush(): Promise<void> {
    if (!this.pool) return;
    await this.pool.query(
      'INSERT INTO ai_state (id, payload, updated_at) VALUES (?, ?, NOW()) ON DUPLICATE KEY UPDATE payload = VALUES(payload), updated_at = NOW()',
      ['main', JSON.stringify(this.state)]
    );
  }

  /** 内容通过审核/自动发布后调用；不阻塞发布主流程。 */
  async onPostPublished(postId: string): Promise<void> {
    const post = this.store.getPostRecord(postId);
    if (!post || post.status !== 'published') return;
    await this.indexPost(post);
    await this.generateAiComment(post);
  }

  /** 审核通过时调用。 */
  async onPostApproved(postId: string): Promise<void> {
    await this.onPostPublished(postId);
  }

  /** 删除帖子时清掉它的知识块，避免已删内容继续被引用。 */
  removePost(postId: string): void {
    const before = this.state.chunks.length;
    this.state.chunks = this.state.chunks.filter((chunk) => chunk.postId !== postId);
    if (this.state.chunks.length !== before) {
      this.searchCache.clear();
      this.schedulePersist();
    }
  }

  async onCommentCreated(postId: string, commentId: string, text: string): Promise<void> {
    const mention = String(text || '').match(/@(袅袅|鸟鸟|鸾鸾|囡囡)(?=\s|，|。|！|？|,|\.|!|\?|$)/);
    if (!mention) return;
    if (this.replying.has(commentId) || this.store.hasAiReply(commentId)) return;
    this.replying.add(commentId);
    try {
      const post = this.store.getPostRecord(postId);
      const comment = this.store.getCommentRecord(commentId);
      if (!post || !comment) return;
      const persona = mention[1] === '囡囡' ? AI_PERSONAS[1] : AI_PERSONAS[0];
      const reply = await this.deepseek.chat(
        '你是校园社区里的 AI 同学，正在回复一条 @ 你的评论。只回应评论内容，不泄露任何用户真实身份，不编造事实；语气自然、简短、友好，不超过 80 字。不要自称真人。',
        `帖子内容：${post.text.slice(0, 800)}\n评论内容：${comment.text.slice(0, 300)}\n请以 ${persona.nickname} 的身份回复。`,
        180
      );
      if (!reply) return;
      this.store.createAiComment(postId, persona.id, reply.slice(0, 240), commentId);
    } catch (error) {
      this.logger.warn(`AI @ 回复失败: ${(error as Error).message}`);
    } finally {
      this.replying.delete(commentId);
    }
  }

  private async backfill(): Promise<void> {
    const posts = this.store.getPublishedPosts().slice(0, 120);
    for (const post of posts) {
      try {
        await this.indexPost(post);
        await this.generateAiComment(post);
      } catch (error) {
        this.logger.warn(`AI 回填帖子 ${post.id} 失败: ${(error as Error).message}`);
      }
    }
  }

  private async indexPost(post: Post): Promise<void> {
    if (this.indexing.has(post.id)) return;
    const existing = this.state.chunks.filter((chunk) => chunk.postId === post.id);
    if (existing.length) return;
    this.indexing.add(post.id);
    try {
      let text = post.text || '';
      const images = post.media.filter((item) => item.kind !== 'video').slice(0, 3);
      for (const image of images) {
        const description = await this.deepseek.describeImage(image.url).catch(() => '');
        if (description) text += `\n[图片描述] ${description}`;
      }
      const hooks = this.store.getInterestHookLabelsForPost(post.id);
      if (hooks.length) text += `\n[兴趣勾子] ${hooks.join('、')}`;
      if (!text.trim()) return;
      const parts = this.chunk(text);
      const vectors = await this.embeddings.embed(parts);
      const createdAt = new Date().toISOString();
      const chunks: AiChunk[] = parts.map((part, index) => ({
        id: randomUUID(),
        postId: post.id,
        text: part,
        embedding: vectors[index] || [],
        author: post.anonymity ? '匿名用户' : this.store.getUserById(post.authorId)?.nickname || '同学',
        anonymity: Boolean(post.anonymity),
        media: post.media.map((item) => item.url),
        hooks,
        createdAt: post.publishedAt || createdAt
      }));
      this.state.chunks.push(...chunks);
      this.searchCache.clear();
      this.schedulePersist();
    } finally {
      this.indexing.delete(post.id);
    }
  }

  private chunk(text: string): string[] {
    const normalized = text.replace(/\r/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (normalized.length <= 700) return [normalized];
    const paragraphs = normalized.split(/\n\n|(?<=[。！？!?])\s*/).filter(Boolean);
    const chunks: string[] = [];
    let current = '';
    for (const paragraph of paragraphs) {
      if (current && current.length + paragraph.length > 650) {
        chunks.push(current.trim());
        current = '';
      }
      current += paragraph;
      if (current.length >= 900) {
        chunks.push(current.trim());
        current = '';
      }
      if (chunks.length >= MAX_CHUNKS_PER_POST) break;
    }
    if (current.trim() && chunks.length < MAX_CHUNKS_PER_POST) chunks.push(current.trim());
    return chunks.slice(0, MAX_CHUNKS_PER_POST);
  }

  private cosine(a: number[], b: number[]): number {
    if (!a.length || a.length !== b.length) return 0;
    let dot = 0;
    let na = 0;
    let nb = 0;
    for (let i = 0; i < a.length; i += 1) {
      dot += a[i] * b[i];
      na += a[i] * a[i];
      nb += b[i] * b[i];
    }
    return na && nb ? dot / Math.sqrt(na * nb) : 0;
  }

  private normalizeSearchText(text: string): string {
    return String(text || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
  }

  private bigrams(text: string): string[] {
    const normalized = this.normalizeSearchText(text);
    if (!normalized) return [];
    if (normalized.length <= 2) return [normalized];
    const result: string[] = [];
    for (let i = 0; i < normalized.length - 1; i += 1) result.push(normalized.slice(i, i + 2));
    return result;
  }

  private overlap(left: string, right: string): number {
    const grams = this.bigrams(left);
    if (!grams.length) return 0;
    const target = this.normalizeSearchText(right);
    let hits = 0;
    for (const gram of grams) if (target.includes(gram)) hits += 1;
    return hits / grams.length;
  }

  private keywordScore(query: string, text: string): number {
    const grams = this.bigrams(query);
    if (!grams.length) return 0;
    const target = this.normalizeSearchText(text);
    let hits = 0;
    for (const gram of grams) if (target.includes(gram)) hits += 1;
    return hits / grams.length;
  }

  private rankChunks(query: string, variants: string[], vectors: number[][]): Array<{ chunk: AiChunk; score: number }> {
    const lexical = Math.max(this.keywordScore(query, query), ...variants.map((variant) => this.keywordScore(variant, query)));
    return this.state.chunks
      .filter((chunk) => {
        const post = this.store.getPostRecord(chunk.postId);
        return Boolean(post && post.status === 'published');
      })
      .map((chunk) => {
        let maxCosine = 0;
        for (let i = 0; i < variants.length; i += 1) {
          const vector = vectors[i];
          if (!vector?.length || !chunk.embedding.length) continue;
          maxCosine = Math.max(maxCosine, this.cosine(vector, chunk.embedding));
        }
        const textScore = Math.max(
          this.keywordScore(query, chunk.text),
          ...variants.map((variant) => this.keywordScore(variant, chunk.text))
        );
        const hookBoost = (chunk.hooks || []).some((hook) =>
          variants.some((variant) => this.overlap(variant, hook) >= 0.4 || this.normalizeSearchText(variant).includes(this.normalizeSearchText(hook)))
        )
          ? 0.03
          : 0;
        const score = maxCosine > 0 ? maxCosine + Math.max(textScore, lexical * 0.2) * 0.08 + hookBoost : textScore;
        return { chunk, score };
      })
      .sort((a, b) => b.score - a.score);
  }

  private async expandQuery(query: string, hooks: string[]): Promise<string[]> {
    const answer = await this.deepseek.chat(
      '你是校园内容搜索的查询扩展器。请把用户问题改写成 2-4 个适合检索校园帖子的短句，补充同义词、上下位词、口语说法或相关场景，不要回答问题，不要解释；只输出 JSON 字符串数组。',
      `用户问题：${query}\n已有兴趣勾子：${hooks.slice(0, 20).join('、') || '无'}`,
      180
    );
    const match = String(answer || '').match(/\[[\s\S]*\]/);
    if (!match) return [];
    try {
      const parsed = JSON.parse(match[0]) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim().slice(0, 60))
        .filter((item) => item.length >= 2 && item !== query)
        .slice(0, 4);
    } catch {
      return [];
    }
  }

  private async searchUncached(query: string, limit: number): Promise<AiChunk[]> {
    const hooks = this.store.getInterestHookLabels(80);
    const directHooks = hooks
      .filter((hook) => query.includes(hook) || hook.includes(query) || this.overlap(query, hook) >= 0.5)
      .slice(0, 3);
    let variants = Array.from(new Set([query, ...directHooks]));
    let vectors = await this.embeddings.embed(variants);
    let ranked = this.rankChunks(query, variants, vectors);

    // If the literal query is weak, let the model generate related campus
    // search phrases. This is the difference between keyword lookup and
    // “describe what I mean” retrieval.
    if (ranked[0]?.score < 0.58) {
      const expanded = await this.expandQuery(query, hooks);
      if (expanded.length) {
        variants = Array.from(new Set([...variants, ...expanded]));
        vectors = await this.embeddings.embed(variants);
        ranked = this.rankChunks(query, variants, vectors);
      }
    }

    let selected = ranked.filter((item) => item.score >= 0.5).slice(0, limit);
    if (!selected.length) {
      // Embedding can be unavailable; keep a bounded fuzzy fallback rather
      // than turning a transient embedding outage into “no content”.
      selected = ranked.filter((item) => item.score >= 0.32).slice(0, Math.min(limit, 3));
    }
    return selected.map((item) => item.chunk);
  }

  private async search(query: string, limit = 5): Promise<AiChunk[]> {
    const key = `${this.normalizeSearchText(query).slice(0, 160)}|${limit}`;
    const cached = this.searchCache.get(key);
    if (cached && Date.now() - cached.at < SEARCH_CACHE_TTL) return cached.chunks;
    const chunks = await this.searchUncached(query, limit);
    this.searchCache.set(key, { chunks, at: Date.now() });
    if (this.searchCache.size > MAX_SEARCH_CACHE) {
      const oldest = this.searchCache.keys().next().value;
      if (oldest) this.searchCache.delete(oldest);
    }
    return chunks;
  }

  private toCitation(chunk: AiChunk): AiCitation {
    return {
      postId: chunk.postId,
      title: chunk.text.slice(0, 36),
      author: chunk.anonymity ? '匿名用户' : chunk.author,
      createdAt: chunk.createdAt,
      snippet: chunk.text.slice(0, 120)
    };
  }

  async chat(user: User, message: string): Promise<{ answer: string; citations: AiCitation[]; conversationId: string }> {
    const text = String(message || '').trim().slice(0, 500);
    if (!text) throw new Error('EMPTY_MESSAGE');
    const conversation = this.getOrCreateConversation(user);
    this.addMessage(conversation.id, 'user', text, []);

    if (/你是谁|你叫什么|你的名字|介绍一下你自己|你是哪位/.test(text)) {
      const answer = '我是鸾鸾，很高兴为你服务。我可以帮你从校园分享里找食堂、图书馆、社团和活动信息。';
      this.addMessage(conversation.id, 'assistant', answer, []);
      return { answer, citations: [], conversationId: conversation.id };
    }

    const chunks = await this.search(text, 5);
    if (!chunks.length) {
      const answer = '我在校园里暂时没有找到和这个问题相关的分享。你可以换个说法，或者去首页看看大家的日常。';
      this.addMessage(conversation.id, 'assistant', answer, []);
      return { answer, citations: [], conversationId: conversation.id };
    }

    const citations = chunks.map((chunk) => this.toCitation(chunk));
    const context = chunks
      .map((chunk, index) => `[来源${index + 1}] 作者：${chunk.anonymity ? '匿名用户' : chunk.author}\n内容：${chunk.text.slice(0, 700)}`)
      .join('\n\n');
    const answer =
      (await this.deepseek.chat(
        '你是“鸾鸾”，校园日常分享社区的 AI 客服。用户问你是谁时，明确回答：“我是鸾鸾，很高兴为你服务”。只能依据“来源”回答，不得编造；如果来源不足，直接说没有找到。不要透露匿名作者的任何真实身份，匿名内容只能称为“匿名用户”。回答使用简洁自然的中文，可带 1-4 句；需要引用时在句末标注 [来源1]。不要输出推理过程。',
        `用户问题：${text}\n\n来源：\n${context}\n\n请回答。`,
        500
      )) || `我找到了一些相关分享：${chunks[0].text.slice(0, 120)}`;
    // Only show the sources the answer actually cites, in citation order.
    // A model can mention that an exact detail is missing while still citing
    // the relevant campus post it used.
    const cited = Array.from(answer.matchAll(/\[来源(\d+)\]/g))
      .map((match) => Number(match[1]) - 1)
      .filter((index, position, list) => index >= 0 && index < citations.length && list.indexOf(index) === position);
    const finalCitations = cited.map((index) => citations[index]);
    this.addMessage(conversation.id, 'assistant', answer.slice(0, 1200), finalCitations);
    return { answer, citations: finalCitations, conversationId: conversation.id };
  }

  private getOrCreateConversation(user: User): AiConversation {
    let conversation = this.state.conversations.find((item) => item.userId === user.id);
    if (!conversation) {
      conversation = {
        id: randomUUID(),
        userId: user.id,
        userName: user.nickname,
        avatar: user.avatar || '',
        lastMessageAt: new Date().toISOString(),
        createdAt: new Date().toISOString()
      };
      this.state.conversations.push(conversation);
    }
    conversation.userName = user.nickname;
    conversation.avatar = user.avatar || '';
    conversation.lastMessageAt = new Date().toISOString();
    this.schedulePersist();
    return conversation;
  }

  private addMessage(conversationId: string, role: 'user' | 'assistant', content: string, citations: AiCitation[]): void {
    const conversation = this.state.conversations.find((item) => item.id === conversationId);
    if (!conversation) return;
    this.state.messages.push({
      id: randomUUID(),
      conversationId,
      role,
      content,
      citations,
      createdAt: new Date().toISOString()
    });
    conversation.lastMessageAt = new Date().toISOString();
    // Keep the single persisted JSON bounded as usage grows. The monitor
    // always shows the latest part of each conversation.
    const conversationMessages = this.state.messages.filter((message) => message.conversationId === conversationId);
    if (conversationMessages.length > MAX_MESSAGES_PER_CONVERSATION) {
      const excess = new Set(conversationMessages.slice(0, conversationMessages.length - MAX_MESSAGES_PER_CONVERSATION).map((message) => message.id));
      this.state.messages = this.state.messages.filter((message) => !excess.has(message.id));
    }
    if (this.state.messages.length > MAX_MESSAGES_TOTAL) {
      this.state.messages = this.state.messages.slice(-MAX_MESSAGES_TOTAL);
    }
    this.schedulePersist();
  }

  history(user: User): AiMessageView[] {
    const conversation = this.state.conversations.find((item) => item.userId === user.id);
    if (!conversation) return [];
    return this.state.messages
      .filter((message) => message.conversationId === conversation.id)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((message) => ({ ...message }));
  }

  setPresence(userId: string, online: boolean): void {
    this.online.set(userId, { online, at: Date.now() });
  }

  private isOnline(userId: string): boolean {
    const state = this.online.get(userId);
    return Boolean(state?.online && Date.now() - state.at < 1000 * 60 * 3);
  }

  listConversations(): AiConversationView[] {
    return this.state.conversations
      .map((conversation) => {
        const messages = this.state.messages.filter((message) => message.conversationId === conversation.id);
        const last = messages[messages.length - 1];
        const currentUser = this.store.getUserById(conversation.userId);
        return {
          id: conversation.id,
          userId: conversation.userId,
          userName: currentUser?.nickname || conversation.userName,
          avatar: currentUser?.avatar || conversation.avatar,
          online: this.isOnline(conversation.userId),
          lastMessage: last?.content?.slice(0, 80) || '',
          lastMessageAt: conversation.lastMessageAt,
          messageCount: messages.length
        };
      })
      .sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt));
  }

  getConversation(conversationId: string): AiConversationDetail | null {
    const conversation = this.state.conversations.find((item) => item.id === conversationId);
    if (!conversation) return null;
    const currentUser = this.store.getUserById(conversation.userId);
    return {
      conversation: {
        id: conversation.id,
        userId: conversation.userId,
        userName: currentUser?.nickname || conversation.userName,
        avatar: currentUser?.avatar || conversation.avatar,
        online: this.isOnline(conversation.userId),
        lastMessage: this.state.messages.filter((message) => message.conversationId === conversation.id).slice(-1)[0]?.content || '',
        lastMessageAt: conversation.lastMessageAt,
        messageCount: this.state.messages.filter((message) => message.conversationId === conversation.id).length
      },
      messages: this.state.messages
        .filter((message) => message.conversationId === conversation.id)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map((message) => ({ ...message }))
    };
  }

  private async generateAiComment(post: Post): Promise<void> {
    if (this.commenting.has(post.id) || this.store.hasAiComment(post.id)) return;
    this.commenting.add(post.id);
    try {
      const persona = AI_PERSONAS[[...post.id].reduce((sum, char) => sum + char.charCodeAt(0), 0) % AI_PERSONAS.length];
      const reply = await this.deepseek.chat(
        '你是校园社区里的 AI 同学，要给一条刚发布的校园日常留一条真诚、简短、积极的中文评论。不要评判、不要说教、不要编造帖子里没有的信息；不超过 60 字；不要自称真人。',
        `帖子内容：${(post.text || '一条校园日常分享').slice(0, 700)}\n请以 ${persona.nickname} 的身份评论。`,
        160
      );
      if (!reply) return;
      this.store.createAiComment(post.id, persona.id, reply.slice(0, 160));
    } catch (error) {
      this.logger.warn(`AI 首评失败: ${(error as Error).message}`);
    } finally {
      this.commenting.delete(post.id);
    }
  }
}
