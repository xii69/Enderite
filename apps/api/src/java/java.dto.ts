import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, IsUrl, Length, Matches, MaxLength, ValidateIf } from 'class-validator';

export const JAVA_VENDOR_IDS = ['CORRETTO', 'TEMURIN', 'CUSTOM'] as const;

export class InstallJavaDto {
  @ApiProperty({ description: 'The node that downloads and stores the runtime' }) @IsUUID() nodeId: string;
  @ApiProperty({ enum: JAVA_VENDOR_IDS }) @IsIn(JAVA_VENDOR_IDS as unknown as string[]) vendor: (typeof JAVA_VENDOR_IDS)[number];
  @ApiPropertyOptional({ description: 'Corretto / Temurin: the Java major version (8, 11, 17, 21 or 25)' })
  @ValidateIf((o: InstallJavaDto) => o.vendor !== 'CUSTOM') @IsInt() @IsIn([8, 11, 17, 21, 25]) major?: number;
  @ApiPropertyOptional({ description: 'Custom: https URL of a .tar.gz JDK/JRE for the node\'s CPU architecture' })
  @ValidateIf((o: InstallJavaDto) => o.vendor === 'CUSTOM') @IsUrl({ protocols: ['https'], require_protocol: true, require_tld: true }) @MaxLength(500) url?: string;
  @ApiPropertyOptional({ description: 'Custom: sha256 of the archive (required: it is how the download is verified)' })
  @ValidateIf((o: InstallJavaDto) => o.vendor === 'CUSTOM') @Matches(/^[0-9a-fA-F]{64}$/, { message: 'sha256 must be 64 hex digits' }) sha256?: string;
  @ApiPropertyOptional({ description: 'Display name. Default: the vendor and version.' }) @IsOptional() @IsString() @Length(1, 64) name?: string;
}
