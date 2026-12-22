import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsISO8601, IsOptional, IsString, Length, Matches, Max, Min } from 'class-validator';
import { Prisma } from '@prisma/client';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() || undefined : value);

export class AuditFilter {
  @ApiPropertyOptional({ description: 'Free text: matches the action, the target id, the IP address, the administrator name and the API key name' })
  @IsOptional() @Transform(trim) @IsString() @Length(1, 100) q?: string;
  @ApiPropertyOptional({ description: 'Exact action ("server.delete") or a prefix ending in a dot ("server.")' })
  @IsOptional() @Transform(trim) @Matches(/^[a-z0-9_.]{1,80}$/, { message: 'action must be lowercase letters, digits, dots and underscores' }) action?: string;
  @ApiPropertyOptional({ description: 'Administrator user name (exact)' }) @IsOptional() @Transform(trim) @IsString() @Length(1, 64) admin?: string;
  @ApiPropertyOptional({ description: 'Id of an API key: only what was done with it' }) @IsOptional() @Transform(trim) @IsString() @Length(1, 64) tokenId?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @Length(1, 64) targetType?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @Length(1, 100) targetId?: string;
  @ApiPropertyOptional({ enum: ['true', 'false'], description: 'Only successful (true) or only failed (false) actions' }) @IsOptional() @IsIn(['true', 'false']) success?: 'true' | 'false';
  @ApiPropertyOptional({ description: 'ISO 8601, inclusive' }) @IsOptional() @IsISO8601({ strict: true }) from?: string;
  @ApiPropertyOptional({ description: 'ISO 8601, exclusive' }) @IsOptional() @IsISO8601({ strict: true }) to?: string;
}
export class AuditListQuery extends AuditFilter {
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page: number = 1;
  @ApiPropertyOptional({ default: 50, maximum: 100 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize: number = 50;
}

/** Builds the Prisma filter shared by the list and the export. */
export function auditWhere(f: AuditFilter): Prisma.AuditLogWhereInput {
  const and: Prisma.AuditLogWhereInput[] = [];
  if (f.action) and.push(f.action.endsWith('.') ? { action: { startsWith: f.action } } : { action: f.action });
  if (f.admin) and.push({ admin: { is: { username: f.admin.toLowerCase() } } });
  if (f.tokenId) and.push({ tokenId: f.tokenId });
  if (f.targetType) and.push({ targetType: f.targetType });
  if (f.targetId) and.push({ targetId: f.targetId });
  if (f.success) and.push({ success: f.success === 'true' });
  if (f.from || f.to) and.push({ createdAt: { ...(f.from ? { gte: new Date(f.from) } : {}), ...(f.to ? { lt: new Date(f.to) } : {}) } });
  if (f.q) {
    and.push({ OR: [
      { action: { contains: f.q, mode: 'insensitive' } }, { targetId: { contains: f.q, mode: 'insensitive' } },
      { ip: { contains: f.q } }, { admin: { is: { username: { contains: f.q.toLowerCase() } } } },
      { tokenName: { contains: f.q, mode: 'insensitive' } },
    ] });
  }
  return and.length ? { AND: and } : {};
}

/** A spreadsheet treats a cell that starts with = + - @ (or a control character) as a formula; neutralise those. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
