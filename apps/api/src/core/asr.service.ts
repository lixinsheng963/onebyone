import { Injectable } from '@nestjs/common';
import { spawn } from 'node:child_process';
import { createHash, createHmac, randomUUID } from 'node:crypto';

type AsrEngine = '16k_zh' | '8k_zh';

const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
const ENGINES = new Set<AsrEngine>(['16k_zh', '8k_zh']);

@Injectable()
export class AsrService {
  private readonly secretId =
    process.env.TENCENT_ASR_SECRET_ID || process.env.COS_SECRET_ID || '';
  private readonly secretKey =
    process.env.TENCENT_ASR_SECRET_KEY || process.env.COS_SECRET_KEY || '';
  private readonly region =
    process.env.TENCENT_ASR_REGION || process.env.COS_REGION || 'ap-guangzhou';
  private readonly host = 'asr.tencentcloudapi.com';
  private readonly service = 'asr';
  private readonly version = '2019-06-14';

  async transcribe(buffer: Buffer, mime: string, filename = '', requestedEngine = ''): Promise<string> {
    if (!this.secretId || !this.secretKey) throw new Error('ASR_NOT_CONFIGURED');
    if (!buffer.length) throw new Error('INVALID_AUDIO');
    if (buffer.length > MAX_AUDIO_BYTES) throw new Error('AUDIO_TOO_LARGE');

    let audio = buffer;
    let audioMime = mime;
    let audioFilename = filename;
    if (isWebm(buffer)) {
      audio = await this.transcodeWebmToWav(buffer);
      audioMime = 'audio/wav';
      audioFilename = 'voice.wav';
    }
    if (audio.length > MAX_AUDIO_BYTES) throw new Error('AUDIO_TOO_LARGE');

    const format = this.voiceFormat(audioMime, audioFilename);
    if (!format) throw new Error('UNSUPPORTED_AUDIO_TYPE');
    const engine: AsrEngine = ENGINES.has(requestedEngine as AsrEngine)
      ? (requestedEngine as AsrEngine)
      : '16k_zh';

    const body = JSON.stringify({
      EngSerViceType: engine,
      SourceType: 1,
      VoiceFormat: format,
      Data: audio.toString('base64'),
      DataLen: audio.length,
      ProjectId: 0,
      SubServiceType: 2,
      UsrAudioKey: randomUUID(),
      FilterDirty: 1,
      FilterModal: 1,
      FilterPunc: 0,
      ConvertNumMode: 1
    });

    const timestamp = Math.floor(Date.now() / 1000);
    const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
    const contentType = 'application/json; charset=utf-8';
    const payloadHash = sha256(body);
    const canonicalHeaders = `content-type:${contentType}\nhost:${this.host}\n`;
    const signedHeaders = 'content-type;host';
    const canonicalRequest = `POST\n/\n\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
    const credentialScope = `${date}/${this.service}/tc3_request`;
    const stringToSign = [
      'TC3-HMAC-SHA256',
      String(timestamp),
      credentialScope,
      sha256(canonicalRequest)
    ].join('\n');
    const secretDate = hmac(`TC3${this.secretKey}`, date);
    const secretService = hmac(secretDate, this.service);
    const secretSigning = hmac(secretService, 'tc3_request');
    const signature = createHmac('sha256', secretSigning).update(stringToSign).digest('hex');
    const authorization =
      `TC3-HMAC-SHA256 Credential=${this.secretId}/${credentialScope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${signature}`;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), Number(process.env.TENCENT_ASR_TIMEOUT_MS || 20000));
    try {
      const response = await fetch(`https://${this.host}`, {
        method: 'POST',
        headers: {
          authorization,
          'content-type': contentType,
          host: this.host,
          'x-tc-action': 'SentenceRecognition',
          'x-tc-timestamp': String(timestamp),
          'x-tc-version': this.version,
          'x-tc-region': this.region
        },
        signal: controller.signal,
        body
      });
      const payload = (await response.json().catch(() => null)) as any;
      const error = payload?.Response?.Error;
      if (!response.ok || error) {
        if (process.env.ASR_DEBUG === 'true') {
          console.error('[asr]', response.status, JSON.stringify(error || payload));
        }
        const code = String(error?.Code || '');
        if (code.startsWith('AuthFailure')) throw new Error('ASR_UNAUTHORIZED');
        if (code.includes('NoSpeech') || code.includes('AudioDecodeFailed')) {
          throw new Error('ASR_NO_SPEECH');
        }
        throw new Error('ASR_FAILED');
      }
      const result = payload?.Response?.Result;
      const text = typeof result === 'string' ? result.trim() : '';
      if (!text) throw new Error('ASR_NO_SPEECH');
      return text.slice(0, 500);
    } catch (error) {
      if (error instanceof Error && ['ASR_NO_SPEECH', 'ASR_FAILED', 'ASR_UNAUTHORIZED'].includes(error.message)) {
        throw error;
      }
      throw new Error('ASR_FAILED');
    } finally {
      clearTimeout(timeout);
    }
  }

  private voiceFormat(mime: string, filename: string): string | null {
    const value = `${mime} ${filename}`.toLowerCase();
    if (value.includes('wav')) return 'wav';
    if (value.includes('mpeg') || value.includes('mp3')) return 'mp3';
    if (value.includes('aac') && !value.includes('mp4') && !value.includes('m4a')) return 'aac';
    if (value.includes('mp4') || value.includes('m4a') || value.includes('octet-stream')) return 'm4a';
    return null;
  }

  private async transcodeWebmToWav(buffer: Buffer): Promise<Buffer> {
    let binary = '';
    try {
      binary = String(require('@ffmpeg-installer/ffmpeg').path || '');
    } catch {
      throw new Error('ASR_TRANSCODE_UNAVAILABLE');
    }
    if (!binary) throw new Error('ASR_TRANSCODE_UNAVAILABLE');

    const output = await new Promise<Buffer>((resolve, reject) => {
      const child = spawn(
        binary,
        ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-t', '60', '-ar', '16000', '-ac', '1', '-f', 'wav', 'pipe:1'],
        { stdio: ['pipe', 'pipe', 'pipe'] }
      );
      const chunks: Buffer[] = [];
      let total = 0;
      let stderr = '';
      let settled = false;
      const finish = (error: Error | null, value?: Buffer) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve(value as Buffer);
      };
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        finish(new Error('ASR_TRANSCODE_FAILED'));
      }, 15000);
      child.stdout.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_AUDIO_BYTES * 2) {
          child.kill('SIGKILL');
          finish(new Error('AUDIO_TOO_LARGE'));
          return;
        }
        chunks.push(chunk);
      });
      child.stderr.on('data', (chunk: Buffer) => {
        if (stderr.length < 2000) stderr += chunk.toString();
      });
      child.on('error', () => finish(new Error('ASR_TRANSCODE_UNAVAILABLE')));
      child.on('close', (code) => {
        if (code === 0 && total > 44) {
          finish(null, Buffer.concat(chunks));
        } else {
          if (process.env.ASR_DEBUG === 'true') console.error('[asr] transcode', code, stderr.slice(0, 500));
          finish(new Error('ASR_TRANSCODE_FAILED'));
        }
      });
      child.stdin.on('error', () => undefined);
      child.stdin.end(buffer);
    });
    return output;
  }
}

function isWebm(buffer: Buffer): boolean {
  return (
    buffer.length >= 4 &&
    buffer[0] === 0x1a &&
    buffer[1] === 0x45 &&
    buffer[2] === 0xdf &&
    buffer[3] === 0xa3
  );
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function hmac(key: string | Buffer, value: string): Buffer {
  return createHmac('sha256', key).update(value).digest();
}
