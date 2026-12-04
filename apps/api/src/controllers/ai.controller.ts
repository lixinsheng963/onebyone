import { Body, Controller, Get, Post, Req, UnauthorizedException } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { ok, requireText, tokenFrom } from '../common';
import { AiService } from '../core/ai.service';
import { StoreService } from '../core/store.service';

@Controller('ai')
export class AiController {
  constructor(
    private readonly ai: AiService,
    private readonly store: StoreService
  ) {}

  @Post('chat')
  async chat(@Body() body: { message?: string }, @Req() req: FastifyRequest) {
    const user = this.store.getUserByToken(tokenFrom(req));
    if (!user) throw new UnauthorizedException('请先登录');
    const message = requireText(body?.message, 500, '消息');
    this.ai.setPresence(user.id, true);
    const result = await this.ai.chat(user, message);
    return ok(result);
  }

  @Get('history')
  history(@Req() req: FastifyRequest) {
    const user = this.store.getUserByToken(tokenFrom(req));
    if (!user) throw new UnauthorizedException('请先登录');
    return ok({ items: this.ai.history(user) });
  }

  @Post('presence')
  presence(@Body() body: { online?: boolean }, @Req() req: FastifyRequest) {
    const user = this.store.getUserByToken(tokenFrom(req));
    if (!user) throw new UnauthorizedException('请先登录');
    this.ai.setPresence(user.id, body?.online === true);
    return ok({ online: body?.online === true });
  }
}
