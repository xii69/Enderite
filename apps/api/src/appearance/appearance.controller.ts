import { Body, Controller, Get, Put, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsObject, IsOptional, IsString, MaxLength } from 'class-validator';
import { AuthedRequest, CurrentAuth, AuthContext, Public } from '../common/http';
import { AppearanceService } from './appearance.service';

export class SiteAppearanceDto {
  @ApiPropertyOptional({ description: 'Language code the panel starts in for everyone who has not chosen one' }) @IsOptional() @IsString() @MaxLength(10) defaultLanguage?: string;
  @ApiPropertyOptional({ description: 'Theme id for everyone who has not chosen one' }) @IsOptional() @IsString() @MaxLength(30) defaultTheme?: string;
}
export class PreferencesDto {
  @ApiPropertyOptional({ nullable: true, description: 'Language code, or null to follow the panel default' }) @IsOptional() @IsString() @MaxLength(10) language?: string | null;
  @ApiPropertyOptional({ nullable: true, description: 'Theme id, or null to follow the panel default' }) @IsOptional() @IsString() @MaxLength(30) theme?: string | null;
  @ApiPropertyOptional({ nullable: true, description: 'The section of a server\'s page that opens first (for example Console), or null for Overview' }) @IsOptional() @IsString() @MaxLength(20) defaultTab?: string | null;
  @ApiPropertyOptional({ nullable: true, type: Object, description: 'Icons of the sidebar\'s categories, for example { "java": { "icon": "flame", "color": "orange" } }. A colour is a name that follows the theme or #rrggbb. It replaces all earlier choices; a category or part left out is automatic, and null resets everything.' }) @IsOptional() @IsObject() categoryIcons?: Record<string, unknown> | null;
}

@ApiTags('appearance')
@Controller()
export class AppearanceController {
  constructor(private readonly appearance: AppearanceService) {}

  @Public() @Get('appearance') @ApiOperation({ summary: 'The panel\'s default language and theme, and the languages and themes on offer. Public: the sign-in page needs it.' })
  site() { return this.appearance.site(); }

  @ApiCookieAuth() @ApiBearerAuth() @Put('settings/appearance') @ApiOperation({ summary: 'Owner: set the panel\'s default language and theme.' })
  setSite(@Body() dto: SiteAppearanceDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.appearance.setSite(dto, a.adminId, req.ip ?? null); }

  @ApiCookieAuth() @ApiBearerAuth() @Get('auth/preferences') @ApiOperation({ summary: 'Your own language, theme, first server section and category icons (null: the panel default).' })
  mine(@CurrentAuth() a: AuthContext) { return this.appearance.mine(a.adminId); }

  @ApiCookieAuth() @ApiBearerAuth() @Put('auth/preferences') @ApiOperation({ summary: 'Change your own language, theme, first server section or category icons. Send null to go back to the panel default.' })
  setMine(@Body() dto: PreferencesDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.appearance.setMine(a.adminId, dto, req.ip ?? null); }
}
