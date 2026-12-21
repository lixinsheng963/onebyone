import { createPool, type Pool } from 'mysql2/promise';
import type { AiCitation } from '../types';

export interface AiChunkRow {
  id: string;
  postId: string;
  text: string;
  embedding: number[];
  author: string;
  anonymity: boolean;
  media: string[];
  hooks: string[];
  createdAt: string;
}

export interface AiConversationRow {
  id: string;
  userId: string;
  userName: string;
  avatar: string;
  lastMessageAt: string;
  createdAt: string;
}

export interface AiMessageRow {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant';
  content: string;
  citations: AiCitation[];
  createdAt: string;
}

interface LegacyState {
  chunks?: AiChunkRow[];
  conversations?: AiConversationRow[];
  messages?: AiMessageRow[];
}

/**
 * AI knowledge and chat persistence.
 *
 * Knowledge chunks, conversations and messages deliberately live in separate
 * tables. The old ai_state JSON is only read once for migration and is never
 * rewritten by the API again.
 */
export class AiRepository {
  private pool: Pool | null = null;

  async init(): Promise<void> {
    this.pool = createPool({
      host: process.env.MYSQL_HOST || '127.0.0.1',
      port: Number(process.env.MYSQL_PORT || 3306),
      user: process.env.MYSQL_USER || 'campus',
      password: process.env.MYSQL_PASSWORD || '',
      database: process.env.MYSQL_DATABASE || 'campus',
      waitForConnections: true,
      connectionLimit: 3,
      timezone: 'Z',
      charset: 'utf8mb4'
    });
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS ai_knowledge_chunks (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        post_public_id VARCHAR(96) NOT NULL,
        chunk_index INT NOT NULL DEFAULT 0,
        content MEDIUMTEXT NOT NULL,
        embedding LONGTEXT NOT NULL,
        author VARCHAR(128) NOT NULL DEFAULT '',
        anonymity TINYINT(1) NOT NULL DEFAULT 0,
        media LONGTEXT NULL,
        hooks LONGTEXT NULL,
        created_at DATETIME(3) NOT NULL,
        KEY idx_ai_chunks_post (post_public_id),
        KEY idx_ai_chunks_created (created_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS ai_conversations (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        user_public_id VARCHAR(96) NOT NULL,
        user_name VARCHAR(128) NOT NULL DEFAULT '',
        avatar VARCHAR(1024) NOT NULL DEFAULT '',
        last_message_at DATETIME(3) NOT NULL,
        created_at DATETIME(3) NOT NULL,
        UNIQUE KEY uk_ai_conversation_user (user_public_id),
        KEY idx_ai_conversation_last (last_message_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS ai_messages (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        conversation_id VARCHAR(64) NOT NULL,
        role VARCHAR(16) NOT NULL,
        content TEXT NOT NULL,
        citations LONGTEXT NULL,
        created_at DATETIME(3) NOT NULL,
        KEY idx_ai_message_conversation (conversation_id, created_at),
        KEY idx_ai_message_created (created_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await this.migrateLegacy();
  }

  private async migrateLegacy(): Promise<void> {
    if (!this.pool) return;
    let legacy: LegacyState | null = null;
    try {
      const [rows] = await this.pool.query<any[]>('SELECT payload FROM ai_state WHERE id = ? LIMIT 1', ['main']);
      const payload = rows[0]?.payload;
      if (payload) legacy = typeof payload === 'string' ? JSON.parse(payload) : payload;
    } catch {
      return;
    }
    if (!legacy) return;
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      for (const chunk of legacy.chunks || []) {
        await connection.query(
          `INSERT IGNORE INTO ai_knowledge_chunks
            (id, post_public_id, chunk_index, content, embedding, author, anonymity, media, hooks, created_at)
           VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`,
          [
            chunk.id,
            chunk.postId,
            chunk.text,
            JSON.stringify(chunk.embedding || []),
            chunk.author || '',
            chunk.anonymity ? 1 : 0,
            JSON.stringify(chunk.media || []),
            JSON.stringify(chunk.hooks || []),
            new Date(chunk.createdAt || Date.now())
          ]
        );
      }
      for (const conversation of legacy.conversations || []) {
        await connection.query(
          `INSERT IGNORE INTO ai_conversations
            (id, user_public_id, user_name, avatar, last_message_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [
            conversation.id,
            conversation.userId,
            conversation.userName || '',
            conversation.avatar || '',
            new Date(conversation.lastMessageAt || Date.now()),
            new Date(conversation.createdAt || Date.now())
          ]
        );
      }
      for (const message of legacy.messages || []) {
        await connection.query(
          `INSERT IGNORE INTO ai_messages
            (id, conversation_id, role, content, citations, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [
            message.id,
            message.conversationId,
            message.role,
            message.content,
            JSON.stringify(message.citations || []),
            new Date(message.createdAt || Date.now())
          ]
        );
      }
      await connection.commit();
    } catch {
      await connection.rollback();
    } finally {
      connection.release();
    }
  }

  async loadChunks(): Promise<AiChunkRow[]> {
    if (!this.pool) return [];
    const [rows] = await this.pool.query<any[]>(
      'SELECT * FROM ai_knowledge_chunks ORDER BY created_at ASC'
    );
    return rows.map((row) => ({
      id: String(row.id),
      postId: String(row.post_public_id),
      text: String(row.content || ''),
      embedding: this.parseNumbers(row.embedding),
      author: String(row.author || ''),
      anonymity: Boolean(row.anonymity),
      media: this.parseArray(row.media),
      hooks: this.parseArray(row.hooks),
      createdAt: this.iso(row.created_at)
    }));
  }

  async loadConversations(): Promise<AiConversationRow[]> {
    if (!this.pool) return [];
    const [rows] = await this.pool.query<any[]>(
      'SELECT * FROM ai_conversations ORDER BY last_message_at ASC'
    );
    return rows.map((row) => ({
      id: String(row.id),
      userId: String(row.user_public_id),
      userName: String(row.user_name || ''),
      avatar: String(row.avatar || ''),
      lastMessageAt: this.iso(row.last_message_at),
      createdAt: this.iso(row.created_at)
    }));
  }

  async loadMessages(): Promise<AiMessageRow[]> {
    if (!this.pool) return [];
    const [rows] = await this.pool.query<any[]>(
      'SELECT * FROM ai_messages ORDER BY created_at ASC'
    );
    return rows.map((row) => ({
      id: String(row.id),
      conversationId: String(row.conversation_id),
      role: row.role === 'assistant' ? 'assistant' : 'user',
      content: String(row.content || ''),
      citations: this.parseCitations(row.citations),
      createdAt: this.iso(row.created_at)
    }));
  }

  async savePostChunks(postId: string, chunks: AiChunkRow[]): Promise<void> {
    if (!this.pool) return;
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      await connection.query('DELETE FROM ai_knowledge_chunks WHERE post_public_id = ?', [postId]);
      for (let index = 0; index < chunks.length; index += 1) {
        const chunk = chunks[index];
        await connection.query(
          `INSERT INTO ai_knowledge_chunks
            (id, post_public_id, chunk_index, content, embedding, author, anonymity, media, hooks, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            chunk.id,
            postId,
            index,
            chunk.text,
            JSON.stringify(chunk.embedding || []),
            chunk.author,
            chunk.anonymity ? 1 : 0,
            JSON.stringify(chunk.media || []),
            JSON.stringify(chunk.hooks || []),
            new Date(chunk.createdAt || Date.now())
          ]
        );
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  async deletePostChunks(postId: string): Promise<void> {
    if (!this.pool) return;
    await this.pool.query('DELETE FROM ai_knowledge_chunks WHERE post_public_id = ?', [postId]);
  }

  async deleteOrphanChunks(): Promise<number> {
    if (!this.pool) return 0;
    const [result] = await this.pool.query<any>(
      `DELETE c FROM ai_knowledge_chunks c
       LEFT JOIN posts p ON p.public_id = c.post_public_id
       WHERE p.id IS NULL OR p.status <> 'published'`
    );
    return Number(result?.affectedRows || 0);
  }

  async updateChunkMeta(id: string, text: string, hooks: string[]): Promise<void> {
    if (!this.pool) return;
    await this.pool.query(
      'UPDATE ai_knowledge_chunks SET content = ?, hooks = ? WHERE id = ?',
      [text, JSON.stringify(hooks), id]
    );
  }

  async upsertConversation(conversation: AiConversationRow): Promise<void> {
    if (!this.pool) return;
    await this.pool.query(
      `INSERT INTO ai_conversations
        (id, user_public_id, user_name, avatar, last_message_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE user_name = VALUES(user_name), avatar = VALUES(avatar),
         last_message_at = VALUES(last_message_at)`,
      [
        conversation.id,
        conversation.userId,
        conversation.userName,
        conversation.avatar,
        new Date(conversation.lastMessageAt),
        new Date(conversation.createdAt)
      ]
    );
  }

  async insertMessage(message: AiMessageRow): Promise<void> {
    if (!this.pool) return;
    await this.pool.query(
      `INSERT IGNORE INTO ai_messages
        (id, conversation_id, role, content, citations, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        message.id,
        message.conversationId,
        message.role,
        message.content,
        JSON.stringify(message.citations || []),
        new Date(message.createdAt)
      ]
    );
  }

  /** Keep the same retention budget as the old JSON state, enforced in SQL. */
  async trim(): Promise<void> {
    if (!this.pool) return;
    await this.pool.query(`
      DELETE m FROM ai_messages m
      JOIN (
        SELECT id FROM (
          SELECT id, ROW_NUMBER() OVER (PARTITION BY conversation_id ORDER BY created_at DESC) AS rn
          FROM ai_messages
        ) ranked WHERE rn > 200
      ) old ON old.id = m.id
    `);
    await this.pool.query(`
      DELETE FROM ai_messages WHERE id NOT IN (
        SELECT id FROM (
          SELECT id FROM ai_messages ORDER BY created_at DESC LIMIT 5000
        ) keep_rows
      )
    `);
  }

  private parseArray(value: unknown): string[] {
    if (Array.isArray(value)) return value.map(String);
    if (typeof value !== 'string' || !value) return [];
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      return [];
    }
  }

  private parseNumbers(value: unknown): number[] {
    if (Array.isArray(value)) return value.map(Number).filter((item) => Number.isFinite(item));
    if (typeof value !== 'string' || !value) return [];
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.map(Number).filter((item) => Number.isFinite(item)) : [];
    } catch {
      return [];
    }
  }

  private parseCitations(value: unknown): AiCitation[] {
    if (Array.isArray(value)) return value as AiCitation[];
    if (typeof value !== 'string' || !value) return [];
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? (parsed as AiCitation[]) : [];
    } catch {
      return [];
    }
  }

  private iso(value: unknown): string {
    const date = value instanceof Date ? value : new Date(String(value || ''));
    return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
  }
}
