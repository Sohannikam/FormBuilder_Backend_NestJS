import { IsIn, IsNotEmpty, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';

export class SaveFormDto {
  @IsString()
  @IsNotEmpty({ message: 'Form ID is required' })
  @MaxLength(64)
  formId!: string;

  @IsString()
  @IsNotEmpty({ message: 'Form Name is required' })
  @MaxLength(255)
  name!: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsObject({ message: 'Form definition must be a valid object' })
  @IsNotEmpty({ message: 'Form definition is required' })
  definition!: Record<string, any>;

  @IsOptional()
  is_lead_form?: number | boolean | string;

  @IsOptional()
  @IsIn(['active', 'inactive'])
  status?: 'active' | 'inactive';
}
