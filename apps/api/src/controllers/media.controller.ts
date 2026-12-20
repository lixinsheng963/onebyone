import { BadRequestException, Controller, ForbiddenException, HttpException, HttpStatus, Post, Req, UnauthorizedException } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { ok, tokenFrom } from '../common';
import { StorageService } from '../core/storage.service';
import { ImageSafetyService } from '../core/image-safety.service';
import { StoreService } from '../core/store.service';
import { AsrService } from '../core/asr.service';

@Controller('media')
export class MediaController {
  constructor(
    private readonly store: StoreService,
    private readonly storage: StorageService,
    private readonly imageSafety: ImageSafetyService,
    private readonly asr: AsrService
  ) {}

  @Post('transcribe')
  async transcribe(@Req() req: FastifyRequest) {
    const user = this.store.getUserByToken(tokenFrom(req));
    if (!user) throw new UnauthorizedException('请先登录');
    if (!user.admittedAt) throw new ForbiddenException('请先完成邀请码认证');
    if (!user.school) throw new ForbiddenException('请到“我的”页面选择学校');
    const engine = String((req.query as any)?.engine || '16k_zh');
    const file = await (req as any).file();
    if (!file) throw new BadRequestException('缺少语音文件');
    try {
      const buffer = await file.toBuffer();
      const text = await this.asr.transcribe(buffer, file.mimetype, file.filename, engine);
      return ok({ text });
    } catch (error) {
      const message = (error as Error).message;
      if (message === 'UNSUPPORTED_AUDIO_TYPE') throw new BadRequestException('只支持 m4a/mp3/wav/aac 语音');
      if (message === 'AUDIO_TOO_LARGE') throw new BadRequestException('语音不能超过 10MB');
      if (message === 'INVALID_AUDIO') throw new BadRequestException('语音文件为空或损坏');
      if (message === 'ASR_NO_SPEECH') throw new BadRequestException('没有识别到语音，请再说一次');
      if (message === 'ASR_NOT_CONFIGURED') throw new HttpException('语音识别服务未配置', HttpStatus.SERVICE_UNAVAILABLE);
      if (message === 'ASR_TRANSCODE_UNAVAILABLE') {
        throw new HttpException('当前设备录音格式需要转码，服务暂不可用', HttpStatus.SERVICE_UNAVAILABLE);
      }
      if (message === 'ASR_TRANSCODE_FAILED') {
        throw new HttpException('语音转码失败，请再试一次', HttpStatus.BAD_REQUEST);
      }
      if (message === 'ASR_UNAUTHORIZED') {
        throw new HttpException('语音识别密钥未授权，请为腾讯云密钥开通 ASR 权限', HttpStatus.SERVICE_UNAVAILABLE);
      }
      throw new HttpException('语音识别暂不可用，请稍后再试', HttpStatus.SERVICE_UNAVAILABLE);
    }
  }

  @Post()
  async upload(@Req() req: FastifyRequest) {
    const user = this.store.getUserByToken(tokenFrom(req));
    if (!user) throw new UnauthorizedException('请先登录');
    if (!user.admittedAt) throw new ForbiddenException('请先完成邀请码认证');
    const purpose = String((req.query as any)?.purpose || '');
    if (!user.school && purpose !== 'avatar') throw new ForbiddenException('请到“我的”页面选择学校');
    const kind = String((req.query as any)?.kind || '') === 'video' ? 'video' : 'image';
    if (purpose === 'avatar' && kind === 'video') throw new BadRequestException('头像必须是图片');
    const file = await (req as any).file();
    if (!file) throw new BadRequestException(kind === 'video' ? '缺少视频文件' : '缺少图片文件');
    try {
      const buffer = await file.toBuffer();
      const media = await this.storage.upload(buffer, file.mimetype, user.id, kind);
      if (kind === 'image') {
        try {
          const safety = await this.imageSafety.check({ url: media.url, mediaId: media.id, ownerId: user.id });
          if (safety.status === 'blocked') {
            await this.storage.deleteMedia([media]);
            throw new BadRequestException('图片未通过内容安全检测');
          }
          media.safetyStatus = safety.status;
          media.safetyLabel = safety.label;
          media.safetyTraceId = safety.traceId;
        } catch (error) {
          if (error instanceof BadRequestException) throw error;
          await this.storage.deleteMedia([media]);
          throw new HttpException('图片内容安全检测暂不可用，请稍后再试', HttpStatus.SERVICE_UNAVAILABLE);
        }
      } else {
        media.safetyStatus = 'unchecked';
        media.safetyLabel = 'video_review';
      }
      return ok(this.store.addMedia(media));
    } catch (error) {
      const message = (error as Error).message;
      if (message === 'UNSUPPORTED_IMAGE_TYPE') throw new BadRequestException('只支持 JPG/PNG/WebP');
      if (message === 'IMAGE_TOO_LARGE') throw new BadRequestException('图片不能超过 8MB');
      if (message === 'INVALID_IMAGE') throw new BadRequestException('图片文件损坏');
      if (message === 'UNSUPPORTED_VIDEO_TYPE') throw new BadRequestException('只支持 MP4 视频');
      if (message === 'VIDEO_TOO_LARGE') throw new BadRequestException('视频不能超过 100MB');
      if (message === 'INVALID_VIDEO') throw new BadRequestException('视频文件损坏');
      throw error;
    }
  }
}
