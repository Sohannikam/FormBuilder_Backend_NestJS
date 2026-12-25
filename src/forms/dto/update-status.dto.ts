import { IsIn, IsNotEmpty } from 'class-validator';

export class UpdateStatusDto {
  @IsNotEmpty()
  @IsIn(['active', 'inactive'])
  status!: 'active' | 'inactive';
}
