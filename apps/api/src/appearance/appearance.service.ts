import { BadRequestException, Injectable } from '@nestjs/common';
import { type CategoryIcons, DEFAULT_LANGUAGE, DEFAULT_THEME, isLanguage, isServerTab, isTheme, LANGUAGES, parseCategoryIcons, readCategoryIcons, THEMES } from '@enderite/shared';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';

const KEY = 'panel.appearance';

export interface SiteAppearance { defaultLanguage: string; defaultTheme: string }
export interface AccountAppearance { language: string | null; theme: string | null; defaultTab: string | null; categoryIcons: CategoryIcons }

/** Language, theme and icons: the panel's defaults (owner) and each administrator's own choice. */
@Injectable()
export class AppearanceService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  /** What everybody gets until they choose otherwise. Public (the sign-in page needs it), so it holds nothing secret. */
  async site(): Promise<SiteAppearance & { languages: typeof LANGUAGES; themes: typeof THEMES }> {
    const v = (await this.prisma.setting.findUnique({ where: { key: KEY } }))?.value as Partial<SiteAppearance> | null | undefined;
    // a stored value that is no longer valid (a language that was removed, say) falls back instead of breaking every page
    return {
      defaultLanguage: isLanguage(v?.defaultLanguage) ? v!.defaultLanguage! : DEFAULT_LANGUAGE,
      defaultTheme: isTheme(v?.defaultTheme) ? v!.defaultTheme! : DEFAULT_THEME,
      languages: LANGUAGES, themes: THEMES,
    };
  }

  async setSite(dto: { defaultLanguage?: string; defaultTheme?: string }, adminId: string, ip: string | null) {
    const cur = await this.site();
    const next: SiteAppearance = { defaultLanguage: cur.defaultLanguage, defaultTheme: cur.defaultTheme };
    if (dto.defaultLanguage !== undefined) { if (!isLanguage(dto.defaultLanguage)) throw new BadRequestException('That language is not available'); next.defaultLanguage = dto.defaultLanguage; }
    if (dto.defaultTheme !== undefined) { if (!isTheme(dto.defaultTheme)) throw new BadRequestException('That theme does not exist'); next.defaultTheme = dto.defaultTheme; }
    await this.prisma.setting.upsert({ where: { key: KEY }, create: { key: KEY, value: next as never }, update: { value: next as never } });
    await this.audit.record({ adminId, action: 'appearance.site', ip, metadata: { defaultLanguage: next.defaultLanguage, defaultTheme: next.defaultTheme } });
    return this.site();
  }

  async mine(adminId: string): Promise<AccountAppearance> {
    const a = await this.prisma.admin.findUniqueOrThrow({ where: { id: adminId }, select: { language: true, theme: true, defaultTab: true, categoryIcons: true } });
    return { language: isLanguage(a.language) ? a.language : null, theme: isTheme(a.theme) ? a.theme : null, defaultTab: isServerTab(a.defaultTab) ? a.defaultTab : null, categoryIcons: readCategoryIcons(a.categoryIcons) };
  }

  async setMine(adminId: string, dto: { language?: string | null; theme?: string | null; defaultTab?: string | null; categoryIcons?: Record<string, unknown> | null }, ip: string | null): Promise<AccountAppearance> {
    const data: Partial<AccountAppearance> = {};
    if (dto.language !== undefined) { if (dto.language !== null && !isLanguage(dto.language)) throw new BadRequestException('That language is not available'); data.language = dto.language; }
    if (dto.theme !== undefined) { if (dto.theme !== null && !isTheme(dto.theme)) throw new BadRequestException('That theme does not exist'); data.theme = dto.theme; }
    if (dto.defaultTab !== undefined) { if (dto.defaultTab !== null && !isServerTab(dto.defaultTab)) throw new BadRequestException('That section does not exist'); data.defaultTab = dto.defaultTab; }
    if (dto.categoryIcons !== undefined) { const r = parseCategoryIcons(dto.categoryIcons ?? {}); if ('error' in r) throw new BadRequestException(r.error); data.categoryIcons = r.icons; }
    if (Object.keys(data).length) {
      await this.prisma.admin.update({ where: { id: adminId }, data: data as Prisma.AdminUpdateInput });
      await this.audit.record({ adminId, action: 'appearance.preferences', targetType: 'admin', targetId: adminId, ip, metadata: { fields: Object.keys(data) } });
    }
    return this.mine(adminId);
  }
}
