import { IsNotEmpty, IsObject } from 'class-validator';

export class UpdateSettingsDto {
  @IsObject({ message: 'patch must be a JSON object' })
  @IsNotEmpty({ message: 'patch is required' })
  patch!: Record<string, any>;
}
