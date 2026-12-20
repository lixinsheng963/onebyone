import { Injectable } from '@nestjs/common';
import { spawn } from 'node:child_process';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import COS from 'cos-nodejs-sdk-v5';
import type { Media } from '../types';

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
const ALLOWED = new Set(['image/jpeg', 'image/png', 'image/webp']);
const VIDEO_ALLOWED = new Set(['video/mp4', 'video/quicktime', 'application/octet-stream']);
const AUDIO_ALLOWED = new Set([
  'audio/mpeg',
  'audio/mp3',
  'audio/mp4',
  'audio/m4a',
  'audio/x-m4a',
  'audio/wav',
  'audio/x-wav',
  'audio/webm',
  'audio/ogg',
  'audio/aac',
  'application/octet-stream'
]);

@Injectable()
export class StorageService {
  private readonly localRoot = resolve(__dirname, '../../uploads');
  private readonly cos: COS | null;
  private readonly bucket = process.env.COS_BUCKET || '';
  private readonly region = process.env.COS_REGION || 'ap-guangzhou';

  constructor() {
    const secretId = process.env.COS_SECRET_ID || '';
    const secretKey = process.env.COS_SECRET_KEY || '';
    this.cos = secretId && secretKey && this.bucket
      ? new COS({ SecretId: secretId, SecretKey: secretKey })
      : null;
  }

  async upload(buffer: Buffer, mime: string, ownerId: string, kind: 'image' | 'video' = 'image'): Promise<Media> {
    if (kind === 'video') {
      if (!VIDEO_ALLOWED.has(mime)) throw new Error('UNSUPPORTED_VIDEO_TYPE');
      if (buffer.length > MAX_VIDEO_BYTES) throw new Error('VIDEO_TOO_LARGE');
      if (buffer.length < 12 || buffer.subarray(4, 8).toString('ascii') !== 'ftyp') throw new Error('INVALID_VIDEO');
      const key = `${new Date().toISOString().slice(0, 10)}/${randomUUID()}.mp4`;
      const media: Media = {
        id: `media_${randomUUID()}`,
        url: '',
        width: 0,
        height: 0,
        kind: 'video',
        mime: 'video/mp4',
        size: buffer.length,
        objectKey: key,
        ownerId,
        storage: this.cos ? 'cos' : 'local'
      };
      if (this.cos) {
        await new Promise<void>((resolvePromise, reject) => {
          this.cos!.putObject(
            { Bucket: this.bucket, Region: this.region, Key: key, Body: buffer, ContentType: 'video/mp4' },
            (error) => (error ? reject(error) : resolvePromise())
          );
        });
        const cdnBase = (process.env.COS_CDN_BASE || '').replace(/\/$/, '');
        media.url = cdnBase ? `${cdnBase}/${key}` : await this.signedUrl(key);
      } else {
        const filePath = resolve(this.localRoot, key);
        mkdirSync(dirname(filePath), { recursive: true });
        writeFileSync(filePath, buffer);
        media.url = `${this.publicBase()}/uploads/${key}`;
      }
      return media;
    }

    if (!ALLOWED.has(mime)) throw new Error('UNSUPPORTED_IMAGE_TYPE');
    if (buffer.length > MAX_BYTES) throw new Error('IMAGE_TOO_LARGE');

    let meta;
    let processed: Buffer;
    try {
      const probe = sharp(buffer, { failOn: 'error', limitInputPixels: 40_000_000 }).rotate();
      meta = await probe.metadata();
      if (!meta.width || !meta.height) throw new Error('INVALID_IMAGE');
      processed = await sharp(buffer, { failOn: 'error', limitInputPixels: 40_000_000 })
        .rotate()
        .resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 82, mozjpeg: true })
        .toBuffer();
    } catch {
      throw new Error('INVALID_IMAGE');
    }
    const output = await sharp(processed).metadata();
    const key = `${new Date().toISOString().slice(0, 10)}/${randomUUID()}.jpg`;
    const media: Media = {
      id: `media_${randomUUID()}`,
      url: '',
      width: output.width || meta.width,
      height: output.height || meta.height,
      kind: 'image',
      mime: 'image/jpeg',
      size: processed.length,
      objectKey: key,
      ownerId,
      storage: this.cos ? 'cos' : 'local'
    };

    if (this.cos) {
      await new Promise<void>((resolvePromise, reject) => {
        this.cos!.putObject(
          { Bucket: this.bucket, Region: this.region, Key: key, Body: processed, ContentType: 'image/jpeg' },
          (error) => (error ? reject(error) : resolvePromise())
        );
      });
      const cdnBase = (process.env.COS_CDN_BASE || '').replace(/\/$/, '');
      media.url = cdnBase ? `${cdnBase}/${key}` : await this.signedUrl(key);
    } else {
      const filePath = resolve(this.localRoot, key);
      mkdirSync(dirname(filePath), { recursive: true });
      writeFileSync(filePath, processed);
      media.url = `${this.publicBase()}/uploads/${key}`;
    }
    media.thumbUrl = media.url;
    return media;
  }

  async uploadVoice(buffer: Buffer, mime: string, ownerId: string): Promise<Media> {
    if (!buffer.length) throw new Error('INVALID_AUDIO');
    if (buffer.length > MAX_AUDIO_BYTES) throw new Error('AUDIO_TOO_LARGE');
    if (!AUDIO_ALLOWED.has(mime) && !mime.toLowerCase().startsWith('audio/')) {
      throw new Error('UNSUPPORTED_AUDIO_TYPE');
    }
    // Always store one playable format. WeChat devices send mp3, while the
    // developer tools produce WebM/Opus; both are normalized to mono mp3.
    const mp3 = await this.transcodeVoiceToMp3(buffer);
    const key = `voice/${new Date().toISOString().slice(0, 10)}/${randomUUID()}.mp3`;
    const media: Media = {
      id: `media_${randomUUID()}`,
      url: '',
      width: 0,
      height: 0,
      kind: 'audio',
      mime: 'audio/mpeg',
      size: mp3.length,
      objectKey: key,
      ownerId,
      storage: this.cos ? 'cos' : 'local'
    };
    if (this.cos) {
      await new Promise<void>((resolvePromise, reject) => {
        this.cos!.putObject(
          { Bucket: this.bucket, Region: this.region, Key: key, Body: mp3, ContentType: 'audio/mpeg' },
          (error) => (error ? reject(error) : resolvePromise())
        );
      });
      const cdnBase = (process.env.COS_CDN_BASE || '').replace(/\/$/, '');
      media.url = cdnBase ? `${cdnBase}/${key}` : await this.signedUrl(key);
    } else {
      const filePath = resolve(this.localRoot, key);
      mkdirSync(dirname(filePath), { recursive: true });
      writeFileSync(filePath, mp3);
      media.url = `${this.publicBase()}/uploads/${key}`;
    }
    return media;
  }

  async deleteMedia(media: Media[]): Promise<void> {
    for (const item of media) {
      const key = item.objectKey;
      if (!key) continue;
      if (this.cos && item.storage === 'cos') {
        await new Promise<void>((resolvePromise) => {
          this.cos!.deleteObject(
            { Bucket: this.bucket, Region: this.region, Key: key },
            () => resolvePromise()
          );
        });
      } else {
        try {
          unlinkSync(resolve(this.localRoot, key));
        } catch {
          // Already removed; deletion is idempotent.
        }
      }
    }
  }

  private publicBase(): string {
    return (process.env.PUBLIC_BASE_URL || `http://127.0.0.1:${process.env.PORT || 3000}`).replace(/\/$/, '');
  }

  private async signedUrl(key: string): Promise<string> {
    return new Promise((resolvePromise, reject) => {
      this.cos!.getObjectUrl(
        { Bucket: this.bucket, Region: this.region, Key: key, Sign: true, Expires: 7 * 24 * 3600 },
        (error, data) => (error ? reject(error) : resolvePromise(data.Url))
      );
    });
  }

  private async transcodeVoiceToMp3(buffer: Buffer): Promise<Buffer> {
    let binary = '';
    try {
      binary = String(require('@ffmpeg-installer/ffmpeg').path || '');
    } catch {
      throw new Error('STORAGE_TRANSCODE_UNAVAILABLE');
    }
    if (!binary) throw new Error('STORAGE_TRANSCODE_UNAVAILABLE');
    return new Promise<Buffer>((resolvePromise, reject) => {
      const child = spawn(
        binary,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          'pipe:0',
          '-t',
          '60',
          '-vn',
          '-ac',
          '1',
          '-ar',
          '16000',
          '-b:a',
          '48k',
          '-map_metadata',
          '-1',
          '-f',
          'mp3',
          'pipe:1'
        ],
        { stdio: ['pipe', 'pipe', 'pipe'] }
      );
      const chunks: Buffer[] = [];
      let total = 0;
      let settled = false;
      const finish = (error: Error | null, value?: Buffer) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolvePromise(value as Buffer);
      };
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        finish(new Error('STORAGE_TRANSCODE_FAILED'));
      }, 15000);
      child.stdout.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_AUDIO_BYTES) {
          child.kill('SIGKILL');
          finish(new Error('AUDIO_TOO_LARGE'));
          return;
        }
        chunks.push(chunk);
      });
      child.stderr.on('data', () => undefined);
      child.on('error', () => finish(new Error('STORAGE_TRANSCODE_UNAVAILABLE')));
      child.on('close', (code) => {
        if (code === 0 && total > 512) finish(null, Buffer.concat(chunks));
        else finish(new Error('INVALID_AUDIO'));
      });
      child.stdin.on('error', () => undefined);
      child.stdin.end(buffer);
    });
  }
}
