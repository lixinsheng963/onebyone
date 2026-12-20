import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, NotFoundException, Param, Post, Req, UnauthorizedException } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { assertId, ok, optionalText, requireText, stringList, tokenFrom } from '../common';
import { AiService } from '../core/ai.service';
import { DeepSeekService } from '../core/deepseek.service';
import { mergeModeration } from '../core/moderation';
import { StorageService } from '../core/storage.service';
import type { CreatePostInput } from '../core/store';
import { StoreService } from '../core/store.service';
import { WechatSafetyService } from '../core/wechat-safety.service';

@Controller('posts')
export class PostsController {
  constructor(
    private readonly store: StoreService,
    private readonly deepseek: DeepSeekService,
    private readonly wechat: WechatSafetyService,
    private readonly storage: StorageService,
    private readonly ai: AiService
  ) {}

  @Get('comments/:commentId/replies')
  replies(@Param('commentId') commentId: string) {
    assertId(commentId, '评论');
    return ok({ commentId, items: [] });
  }

  @Get(':publicId/comments')
  comments(@Param('publicId') publicId: string, @Req() req: FastifyRequest) {
    assertId(publicId, '内容');
    const viewer = this.store.getUserByToken(tokenFrom(req));
    return ok(this.store.getComments(publicId, viewer));
  }

  @Get(':publicId')
  detail(@Param('publicId') publicId: string, @Req() req: FastifyRequest) {
    assertId(publicId, '内容');
    const result = this.store.getPost(publicId, tokenFrom(req));
    if (!result) return ok(null);
    return ok(result);
  }

  @Post()
  async create(@Body() body: any, @Req() req: FastifyRequest) {
    const token = tokenFrom(req);
    const user = this.store.getUserByToken(token);
    if (!user) throw new UnauthorizedException('请先登录');
    const text = requireText(body?.text, 2000, '正文');
    const mediaIds = stringList(body?.mediaIds, 9, 96, '媒体').map((item) => assertId(item, '媒体'));
    const topic = optionalText(body?.topic, 30, '话题');
    const location = optionalText(body?.location, 50, '地点');
    const latitude = body?.latitude === undefined || body?.latitude === null ? undefined : Number(body.latitude);
    const longitude = body?.longitude === undefined || body?.longitude === null ? undefined : Number(body.longitude);
    if ((latitude === undefined) !== (longitude === undefined)) {
      throw new BadRequestException('地点坐标必须同时提供');
    }
    if (latitude !== undefined && (!Number.isFinite(latitude) || latitude < -90 || latitude > 90)) {
      throw new BadRequestException('纬度格式不正确');
    }
    if (longitude !== undefined && (!Number.isFinite(longitude) || longitude < -180 || longitude > 180)) {
      throw new BadRequestException('经度格式不正确');
    }
    const input: CreatePostInput = {
      text,
      mediaIds,
      topic,
      location,
      latitude,
      longitude,
      anonymity: body?.anonymity === true,
      commentsEnabled: body?.commentsEnabled !== false
    };
    const selectedMedia = this.store.findOwnedMedia(mediaIds, user.id);
    const selectedVideos = selectedMedia.filter((item) => item.kind === 'video');
    if (selectedVideos.length > 3) {
      throw new BadRequestException('视频最多添加 3 个');
    }
    const hasVideo = selectedVideos.length > 0;
    const images = selectedMedia.filter((item) => item.kind !== 'video').map((item) => item.url);
    // 视频不做 AI 审核，全部进入人工审核队列；图片和文字交给 AI 安全审核。
    const [ai, wechat, hooks] = hasVideo
      ? [null, null, [] as string[]]
      : await Promise.all([
          this.deepseek.classify(text, images),
          this.wechat.scanText(text, user.openid),
          this.deepseek
            .extractInterestHooks(text, images, this.store.getInterestHookLabels())
            .catch(() => [] as string[])
        ]);
    input.aiImageReviewed = !hasVideo && images.length > 0 && ai !== null;
    input.hasVideo = hasVideo;
    const extra = ai && wechat ? mergeModeration(wechat, ai) : ai || wechat;
    let created: ReturnType<StoreService['createPost']>;
    try {
      created = this.store.createPost(input, token, extra);
    } catch (error) {
      this.mapPostError(error);
    }
    try {
      this.store.attachInterestHooks('post', created!.post.id, hooks);
    } catch {
      // 兴趣勾子失败不能影响内容发布。
    }
    void this.ai.onPostPublished(created!.post.id).catch(() => undefined);
    return ok(created!);
  }

  @Post(':publicId/like')
  like(@Param('publicId') publicId: string, @Req() req: FastifyRequest) {
    assertId(publicId, '内容');
    try {
      return ok(this.store.setLike(publicId, tokenFrom(req), true));
    } catch (error) {
      this.mapInteractionError(error);
    }
  }

  @Delete(':publicId/like')
  unlike(@Param('publicId') publicId: string, @Req() req: FastifyRequest) {
    assertId(publicId, '内容');
    try {
      return ok(this.store.setLike(publicId, tokenFrom(req), false));
    } catch (error) {
      this.mapInteractionError(error);
    }
  }

  @Post(':publicId/favorite')
  favorite(@Param('publicId') publicId: string, @Req() req: FastifyRequest) {
    assertId(publicId, '内容');
    try {
      return ok(this.store.setFavorite(publicId, tokenFrom(req), true));
    } catch (error) {
      this.mapInteractionError(error);
    }
  }

  @Delete(':publicId/favorite')
  unfavorite(@Param('publicId') publicId: string, @Req() req: FastifyRequest) {
    assertId(publicId, '内容');
    try {
      return ok(this.store.setFavorite(publicId, tokenFrom(req), false));
    } catch (error) {
      this.mapInteractionError(error);
    }
  }

  @Post(':publicId/share')
  share(@Param('publicId') publicId: string) {
    assertId(publicId, '内容');
    try {
      return ok(this.store.recordShare(publicId));
    } catch (error) {
      if ((error as Error).message === 'NOT_FOUND') throw new NotFoundException('内容不存在');
      throw error;
    }
  }

  @Post(':publicId/view')
  view(@Param('publicId') publicId: string, @Req() req: FastifyRequest) {
    assertId(publicId, '内容');
    const token = tokenFrom(req);
    const user = this.store.getUserByToken(token);
    const key = user?.id ?? (req.ip || 'anonymous');
    try {
      return ok(this.store.recordView(publicId, key));
    } catch (error) {
      this.mapPostError(error);
    }
  }

  @Delete(':publicId')
  async remove(@Param('publicId') publicId: string, @Req() req: FastifyRequest) {
    assertId(publicId, '内容');
    try {
      const media = this.store.deletePost(publicId, tokenFrom(req));
      this.ai.removePost(publicId);
      await this.storage.deleteMedia(media);
      return ok({ deleted: true });
    } catch (error) {
      if ((error as Error).message === 'AUTH_REQUIRED') throw new UnauthorizedException('请先登录');
      if ((error as Error).message === 'FORBIDDEN') throw new ForbiddenException('只能删除自己的内容');
      if ((error as Error).message === 'NOT_FOUND') throw new NotFoundException('内容不存在');
      throw error;
    }
  }

  @Post(':publicId/pin')
  pin(@Param('publicId') publicId: string, @Req() req: FastifyRequest) {
    return this.setPin(publicId, req, true);
  }

  @Delete(':publicId/pin')
  unpin(@Param('publicId') publicId: string, @Req() req: FastifyRequest) {
    return this.setPin(publicId, req, false);
  }

  private setPin(publicId: string, req: FastifyRequest, pinned: boolean) {
    assertId(publicId, '内容');
    try {
      return ok(this.store.setPinned(publicId, tokenFrom(req), pinned));
    } catch (error) {
      if ((error as Error).message === 'AUTH_REQUIRED') throw new UnauthorizedException('请先登录');
      if ((error as Error).message === 'FORBIDDEN') throw new ForbiddenException('只能置顶自己的内容');
      if ((error as Error).message === 'PIN_LIMIT') throw new BadRequestException('置顶条数最高只能达五条，现您已达标！');
      if ((error as Error).message === 'NOT_FOUND') throw new NotFoundException('内容不存在');
      throw error;
    }
  }

  private mapInteractionError(error: unknown): never {
    const message = (error as Error).message;
    if (message === 'AUTH_REQUIRED') throw new UnauthorizedException('请先登录');
    if (message === 'NOT_FOUND') throw new NotFoundException('内容不存在');
    if (message === 'ACCOUNT_MUTED') throw new ForbiddenException('账号已被禁言，暂时无法点赞或收藏');
    if (message === 'ACCOUNT_DISABLED') throw new ForbiddenException('账号已被停用');
    if (message === 'INVITE_REQUIRED') throw new ForbiddenException('请先完成邀请码认证');
    if (message === 'SCHOOL_REQUIRED') throw new ForbiddenException('请到“我的”页面选择学校');
    throw error as Error;
  }

  private mapPostError(error: unknown): never {
    const message = (error as Error).message;
    if (message === 'AUTH_REQUIRED') throw new UnauthorizedException('请先登录');
    if (message === 'NOT_FOUND') throw new NotFoundException('内容不存在');
    if (message === 'COMMENTS_CLOSED') throw new BadRequestException('该内容已关闭评论');
    if (message === 'ACCOUNT_MUTED') throw new ForbiddenException('账号已被禁言，暂时无法发布内容');
    if (message === 'ACCOUNT_DISABLED') throw new ForbiddenException('账号已被停用');
    if (message === 'INVITE_REQUIRED') throw new ForbiddenException('请先完成邀请码认证');
    if (message === 'SCHOOL_REQUIRED') throw new ForbiddenException('请到“我的”页面选择学校');
    throw error as Error;
  }

  @Post(':publicId/comments')
  async comment(@Param('publicId') publicId: string, @Body() body: any, @Req() req: FastifyRequest) {
    assertId(publicId, '内容');
    const token = tokenFrom(req);
    const user = this.store.getUserByToken(token);
    if (!user) throw new UnauthorizedException('请先登录');
    const audio = parseVoiceAudio(body);
    let text: string;
    if (audio) {
      const rawText = typeof body?.text === 'string' ? body.text.trim() : '';
      if (rawText.length > 500) throw new BadRequestException('评论内容不能超过 500 字');
      text = rawText || '[语音]';
    } else {
      text = requireText(body?.text, 500, '评论');
    }
    const replyToCommentId = body?.replyToCommentId ? assertId(body.replyToCommentId, '回复评论') : undefined;
    const [ai, wechat, hooks] = await Promise.all([
      this.deepseek.classify(text),
      this.wechat.scanText(text, user.openid),
      this.deepseek
        .extractInterestHooks(text, [], this.store.getInterestHookLabels())
        .catch(() => [] as string[])
    ]);
    const extra = ai && wechat ? mergeModeration(wechat, ai) : ai || wechat;
    let created: ReturnType<StoreService['createComment']>;
    try {
      created = this.store.createComment(publicId, text, token, replyToCommentId, body?.anonymity === true, extra, audio);
    } catch (error) {
      this.mapPostError(error);
    }
    try {
      this.store.attachInterestHooks('comment', created!.comment.id, hooks);
    } catch {
      // 兴趣勾子失败不能影响评论发布。
    }
    void this.ai.onCommentCreated(publicId, created!.comment.id, text).catch(() => undefined);
    return ok(created!);
  }
}

function parseVoiceAudio(body: any): { audioUrl: string; audioDurationMs: number } | undefined {
  const rawUrl = typeof body?.audioUrl === 'string' ? body.audioUrl.trim() : '';
  if (!rawUrl) return undefined;
  if (!/^https?:\/\//i.test(rawUrl) && !rawUrl.startsWith('/uploads/')) {
    throw new BadRequestException('语音地址不正确');
  }
  if (!/\/voice\//.test(rawUrl)) throw new BadRequestException('语音地址不正确');
  const duration = Math.round(Number(body?.audioDurationMs));
  if (!Number.isFinite(duration) || duration < 500 || duration > 60000) {
    throw new BadRequestException('语音时长不正确');
  }
  return { audioUrl: rawUrl, audioDurationMs: duration };
}
