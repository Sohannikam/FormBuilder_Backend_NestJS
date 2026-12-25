import { Module } from '@nestjs/common';
import { FormsController } from './forms.controller.js';
import { FormsRepository } from './forms.repository.js';
import { FormsService } from './forms.service.js';

@Module({
  controllers: [FormsController],
  providers: [FormsService, FormsRepository],
  exports: [FormsService, FormsRepository],
})
export class FormsModule {}
