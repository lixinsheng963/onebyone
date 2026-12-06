import { Injectable } from '@nestjs/common';

interface CacheEntry {
  vector: number[];
  at: number;
}

@Injectable()
export class EmbeddingService {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly maxCache = Math.max(100, Math.min(2000, Number(process.env.EMBEDDING_CACHE_SIZE || 600)));

  get enabled(): boolean {
    return Boolean(process.env.EMBEDDING_API_KEY && process.env.EMBEDDING_MODEL);
  }

  get dimension(): number {
    return Number(process.env.EMBEDDING_DIM || 1024);
  }

  async embed(texts: string[]): Promise<number[][]> {
    const clean = texts.map((text) => String(text || '').trim().slice(0, 6000));
    if (!clean.length) return [];
    if (!this.enabled) return clean.map(() => []);

    const output: number[][] = new Array(clean.length).fill(null).map(() => []);
    const missing: number[] = [];
    for (let i = 0; i < clean.length; i += 1) {
      const cached = this.cache.get(clean[i]);
      if (cached && Date.now() - cached.at < 1000 * 60 * 60 * 6) {
        output[i] = cached.vector;
        // True LRU: refresh insertion order on every hit.
        this.cache.delete(clean[i]);
        this.cache.set(clean[i], cached);
      } else {
        if (cached) this.cache.delete(clean[i]);
        missing.push(i);
      }
    }
    if (!missing.length) return output;

    const base = (process.env.EMBEDDING_BASE_URL || 'https://api.siliconflow.cn/v1').replace(/\/$/, '');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), Number(process.env.EMBEDDING_TIMEOUT_MS || 12000));
    try {
      const response = await fetch(`${base}/embeddings`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${process.env.EMBEDDING_API_KEY}`
        },
        signal: controller.signal,
        body: JSON.stringify({
          model: process.env.EMBEDDING_MODEL,
          input: missing.map((index) => clean[index]),
          encoding_format: 'float'
        })
      });
      if (!response.ok) return output;
      const payload = (await response.json()) as any;
      const data = Array.isArray(payload?.data) ? payload.data : [];
      for (let i = 0; i < missing.length; i += 1) {
        const item = data[i];
        const vector = Array.isArray(item?.embedding) ? item.embedding.map(Number) : [];
        if (vector.length !== this.dimension) continue;
        output[missing[i]] = vector;
        this.cache.set(clean[missing[i]], { vector, at: Date.now() });
        if (this.cache.size > this.maxCache) {
          const oldest = this.cache.keys().next().value;
          if (oldest) this.cache.delete(oldest);
        }
      }
      return output;
    } catch {
      return output;
    } finally {
      clearTimeout(timeout);
    }
  }

  async embedOne(text: string): Promise<number[]> {
    const [vector] = await this.embed([text]);
    return vector || [];
  }
}
