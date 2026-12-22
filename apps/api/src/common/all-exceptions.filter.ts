import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly log = new Logger('HTTP');
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();
    const requestId = randomUUID();
    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message: string | string[] = 'Internal server error';
    let error = 'Internal Server Error';
    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const r = exception.getResponse();
      if (typeof r === 'string') message = r;
      else {
        const o = r as { message?: string | string[]; error?: string; retryAfter?: number };
        if (o.retryAfter) res.setHeader('Retry-After', String(o.retryAfter));
        message = o.message ?? exception.message;
        error = o.error ?? exception.name;
      }
    }
    else {
      // Errors raised by Express middleware (body-parser: too large, malformed JSON, ...) carry their own 4xx status.
      const e = exception as { status?: unknown; statusCode?: unknown; expose?: unknown; message?: unknown };
      const code = typeof e?.status === 'number' ? e.status : typeof e?.statusCode === 'number' ? e.statusCode : 0;
      if (code >= 400 && code < 500 && e.expose === true) {
        status = code;
        message = typeof e.message === 'string' ? e.message : message;
        error = status === 413 ? 'Payload Too Large' : status === 400 ? 'Bad Request' : error;
      }
    }
    if (status >= 500) {
      this.log.error(`[${requestId}] ${req.method} ${req.url}: ${(exception as Error)?.stack ?? String(exception)}`);
    }
    res.status(status).json({ statusCode: status, error, message, requestId });
  }
}
