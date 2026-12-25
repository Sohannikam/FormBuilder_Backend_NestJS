import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UseInterceptors,
} from '@nestjs/common';
import { AnyFilesInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { SaveFormDto } from './dto/save-form.dto.js';
import { UpdateSettingsDto } from './dto/update-settings.dto.js';
import { UpdateStatusDto } from './dto/update-status.dto.js';
import { FormsService } from './forms.service.js';

@Controller()
export class FormsController {
  constructor(private readonly formsService: FormsService) {}

  @Post('formconfig/save')
  async saveDefinition(
    @Body() dto: SaveFormDto,
    @Headers('x-user-id') userIdHeader: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.formsService.saveDefinition(dto, userIdHeader);
    res.status(result.isUpdate ? HttpStatus.OK : HttpStatus.CREATED);
    return result;
  }

  @Get('formconfig/forms/last')
  async getLastForm() {
    return this.formsService.getLastForm();
  }

  @Get('formconfig/forms')
  async listForms(@Query('page') page?: string, @Query('limit') limit?: string) {
    return this.formsService.listForms(Number(page), Number(limit));
  }

  @Get('formconfig/form/:formId')
  async getForm(
    @Param('formId') formId: string,
    @Query('includeInactive') includeInactive?: string,
    @Query('source') source?: string,
    @Query('page_url') pageUrl?: string,
    @Headers('referer') referer?: string,
  ) {
    return this.formsService.getForm(formId, {
      includeInactive: includeInactive === 'true',
      source,
      pageUrl: pageUrl || referer,
    });
  }

  @Put('formconfig/form/:formId/settings')
  async updateSettings(
    @Param('formId') formId: string,
    @Body() dto: UpdateSettingsDto,
    @Headers('x-user-id') userIdHeader?: string,
  ) {
    return this.formsService.updateSettings(formId, dto, userIdHeader);
  }

  @Patch('formconfig/form/:formId/status')
  async updateStatus(
    @Param('formId') formId: string,
    @Body() dto: UpdateStatusDto,
    @Headers('x-user-id') userIdHeader?: string,
  ) {
    return this.formsService.updateStatus(formId, dto.status, userIdHeader);
  }

  @Get('formconfig/form/:formId/submissions')
  async listSubmissions(
    @Param('formId') formId: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.formsService.listSubmissions(formId, Number(page), Number(limit));
  }

  /**
   * Public form submission endpoint.
   * Supports both multipart/form-data (embed.js FormData) and application/json.
   */
  @Post('form/submit')
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(AnyFilesInterceptor())
  async submitForm(@Body() body: Record<string, any>) {
    return this.formsService.submitForm(body);
  }

  /**
   * Internal replacements for external CMS endpoints (cms.coachgenie.in/API)
   */
  @Post('API/getDefinations')
  @HttpCode(HttpStatus.OK)
  async getDefinitionsPost() {
    return this.formsService.getFieldDefinitions();
  }

  @Get('formconfig/field-definitions')
  async getDefinitionsGet() {
    return this.formsService.getFieldDefinitions();
  }

  @Post('API/categorySlugList')
  @HttpCode(HttpStatus.OK)
  getDropdownOptionsPost(@Body('slug') slug?: string) {
    return this.formsService.getDropdownOptions(slug ?? '');
  }

  @Get('formconfig/dropdown-options/:slug')
  getDropdownOptionsGet(@Param('slug') slug: string) {
    return this.formsService.getDropdownOptions(slug);
  }
}
