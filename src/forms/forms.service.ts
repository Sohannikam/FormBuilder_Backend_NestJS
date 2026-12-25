import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DateTime } from 'luxon';
import {
  ALLOWED_SETTINGS_KEYS,
  CUSTOMER_ALLOWED_COLUMNS,
  CUSTOMER_ENUM_VALUES,
  CUSTOMER_INT_COLUMNS,
  CUSTOMER_VARCHAR_LIMITS,
  DEFAULT_CUSTOMER_DEFINITIONS,
  DEFAULT_DROPDOWN_OPTIONS,
} from './forms.constants.js';
import type { SaveFormDto } from './dto/save-form.dto.js';
import type { UpdateSettingsDto } from './dto/update-settings.dto.js';
import { FormsRepository } from './forms.repository.js';

export interface CompiledField {
  id?: string;
  type?: string;
  label?: string;
  nameKey?: string;
  name?: string;
  required?: boolean | string | number;
  options?: Array<{ label?: string; value?: string | number }>;
  min?: number;
  max?: number;
  validation?: {
    pattern?: string;
    min_length?: number;
    max_length?: number;
  };
}

@Injectable()
export class FormsService {
  private readonly logger = new Logger(FormsService.name);

  constructor(private readonly formsRepo: FormsRepository) {}

  private nowUtcSql(): string {
    return DateTime.now().toUTC().toFormat('yyyy-MM-dd HH:mm:ss');
  }

  private normalizeUserId(rawUserId?: string | number): number {
    const parsed = Number(rawUserId);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : 1;
  }

  private parseBooleanFlag(val: unknown): number {
    if (val === true || val === 1 || val === '1' || val === 'true') {
      return 1;
    }
    return 0;
  }

  private safeJsonParse<T = Record<string, any>>(raw: unknown, fallback: T): T {
    if (raw === null || raw === undefined) return fallback;
    if (typeof raw === 'object') return raw as T;
    if (typeof raw !== 'string') return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }

  private sanitizeString(value: string): string {
    return value
      .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
      .replace(/on\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/javascript:/gi, '')
      .trim();
  }

  private normalizeSubmittedBody(rawBody: Record<string, any>): Record<string, any> {
    const normalized: Record<string, any> = {};
    for (const [key, value] of Object.entries(rawBody ?? {})) {
      if (key.endsWith('[]')) {
        const cleanKey = key.slice(0, -2);
        normalized[cleanKey] = Array.isArray(value) ? value : [value];
      } else {
        normalized[key] = value;
      }
    }
    return normalized;
  }

  private validateAndExtractFieldValue(
    field: CompiledField,
    body: Record<string, any>,
  ): { hasValue: boolean; value: any } {
    const nameKey = field.nameKey || field.name;
    if (!nameKey) {
      return { hasValue: false, value: undefined };
    }

    const label = field.label || nameKey;
    const isRequired =
      field.required === true || field.required === 1 || field.required === '1' || field.required === 'true';
    const fieldType = (field.type || 'short_text').toLowerCase();

    let raw = body[nameKey];

    if (Array.isArray(raw)) {
      const cleanedArr = raw
        .map((item) => (typeof item === 'string' ? this.sanitizeString(item) : item))
        .filter((item) => item !== '' && item !== null && item !== undefined);

      if (isRequired && cleanedArr.length === 0) {
        throw new BadRequestException(`${label} is required.`);
      }
      if (cleanedArr.length === 0) {
        return { hasValue: false, value: undefined };
      }
      return { hasValue: true, value: cleanedArr };
    }

    if (typeof raw === 'string') {
      raw = this.sanitizeString(raw);
    }

    const isEmpty = raw === undefined || raw === null || raw === '';
    if (isRequired && isEmpty) {
      throw new BadRequestException(`${label} is required.`);
    }
    if (isEmpty) {
      return { hasValue: false, value: undefined };
    }

    const strVal = String(raw);
    const minLen = field.validation?.min_length;
    const maxLen = field.validation?.max_length;

    if (minLen !== undefined && strVal.length < Number(minLen)) {
      throw new BadRequestException(`${label} must be at least ${minLen} characters.`);
    }
    if (maxLen !== undefined && strVal.length > Number(maxLen)) {
      throw new BadRequestException(`${label} must be at most ${maxLen} characters.`);
    }

    switch (fieldType) {
      case 'email': {
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
        if (!emailRegex.test(strVal)) {
          throw new BadRequestException(`Invalid ${label}. Please enter a valid email.`);
        }
        break;
      }
      case 'url': {
        try {
          const parsedUrl = new URL(strVal);
          if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
            throw new Error('Invalid protocol');
          }
        } catch {
          throw new BadRequestException(`Invalid ${label}. Please enter a valid URL.`);
        }
        break;
      }
      case 'number':
      case 'integer': {
        const num = Number(raw);
        if (!Number.isFinite(num)) {
          throw new BadRequestException(`${label} must be a valid number.`);
        }
        if (fieldType === 'integer' && !Number.isInteger(num)) {
          throw new BadRequestException(`${label} must be an integer.`);
        }
        if (field.min !== undefined && num < Number(field.min)) {
          throw new BadRequestException(`${label} must be >= ${field.min}.`);
        }
        if (field.max !== undefined && num > Number(field.max)) {
          throw new BadRequestException(`${label} must be <= ${field.max}.`);
        }
        raw = num;
        break;
      }
      case 'date': {
        const dt = DateTime.fromISO(strVal);
        if (!dt.isValid) {
          throw new BadRequestException(`${label} must be a valid date (YYYY-MM-DD).`);
        }
        break;
      }
      case 'datetime': {
        const dt =
          DateTime.fromISO(strVal).isValid
            ? DateTime.fromISO(strVal)
            : DateTime.fromFormat(strVal, 'yyyy-MM-dd HH:mm:ss');
        if (!dt.isValid) {
          throw new BadRequestException(`${label} must be a valid datetime.`);
        }
        break;
      }
      case 'json': {
        if (typeof raw === 'string') {
          try {
            raw = JSON.parse(raw);
          } catch {
            throw new BadRequestException(`${label} must be valid JSON.`);
          }
        }
        break;
      }
      default:
        break;
    }

    if (field.validation?.pattern) {
      let regex: RegExp;
      try {
        regex = new RegExp(field.validation.pattern);
      } catch {
        throw new InternalServerErrorException(`Invalid validation regex configured for ${label}.`);
      }
      if (!regex.test(strVal)) {
        throw new BadRequestException(`${label} has an invalid format.`);
      }
    }

    return { hasValue: true, value: raw };
  }

  private buildLeadPayload(
    validatedData: Record<string, any>,
    body: Record<string, any>,
    now: string,
    userId: number,
  ): Record<string, any> {
    const resolvedName =
      validatedData.name ||
      validatedData.full_name ||
      [validatedData.first_name, validatedData.last_name].filter(Boolean).join(' ').trim();

    if (!resolvedName || typeof resolvedName !== 'string') {
      throw new BadRequestException('Lead name is required for this form');
    }

    const leadData: Record<string, any> = {
      name: resolvedName.slice(0, CUSTOMER_VARCHAR_LIMITS.name),
      company_id: 1,
      record_index: 0,
      record_type: 'individual',
      type: 'lead',
      status: 'active',
      is_password_update: 'n',
      customer_portal_access: 'no',
      created_date: now,
      created_by: userId,
      modified_by: userId,
    };

    for (const column of CUSTOMER_ALLOWED_COLUMNS) {
      let candidate = validatedData[column];

      // Allow country_code passed directly or via <phone_field>_country selector from embed.js
      if (candidate === undefined && column === 'country_code') {
        const phoneCountryKey = Object.keys(body).find((k) => k.endsWith('_country'));
        if (phoneCountryKey) {
          candidate = body[phoneCountryKey];
        }
      }

      if (candidate === undefined || candidate === null || candidate === '') {
        continue;
      }

      if (CUSTOMER_INT_COLUMNS.has(column)) {
        const normalizedInt =
          typeof candidate === 'string'
            ? Number(candidate.replace(/^\+/, '').trim())
            : Number(candidate);
        if (Number.isInteger(normalizedInt)) {
          leadData[column] = normalizedInt;
        }
        continue;
      }

      if (CUSTOMER_ENUM_VALUES[column]) {
        const strEnum = String(candidate).toLowerCase().trim();
        if (CUSTOMER_ENUM_VALUES[column].has(strEnum)) {
          leadData[column] = strEnum;
        }
        continue;
      }

      const strValue = Array.isArray(candidate) ? candidate.join(', ') : String(candidate);
      const maxLimit = CUSTOMER_VARCHAR_LIMITS[column];
      leadData[column] = maxLimit ? strValue.slice(0, maxLimit) : strValue;
    }

    return leadData;
  }

  async saveDefinition(dto: SaveFormDto, rawUserId?: string | number) {
    const userId = this.normalizeUserId(rawUserId);
    const now = this.nowUtcSql();
    const isLeadForm = this.parseBooleanFlag(dto.is_lead_form);

    const result = await this.formsRepo.upsertFormDefinition({
      formId: dto.formId.trim(),
      name: dto.name.trim(),
      description: (dto.description ?? '').trim(),
      status: dto.status ?? 'active',
      definitionJson: JSON.stringify(dto.definition),
      isLeadForm,
      userId,
      now,
    });

    return {
      success: true,
      isUpdate: result.isUpdate,
      message: result.isUpdate
        ? 'Form definition updated successfully'
        : 'Form definition saved successfully',
      data: {
        formId: dto.formId.trim(),
        status: dto.status ?? 'active',
      },
    };
  }

  async getForm(
    formId: string,
    options: { includeInactive?: boolean; source?: string; pageUrl?: string } = {},
  ) {
    const trimmedId = (formId ?? '').trim();
    if (!trimmedId || trimmedId === 'null' || trimmedId === 'undefined') {
      throw new BadRequestException('Form ID is required');
    }

    const includeInactive = Boolean(options.includeInactive);
    const record = await this.formsRepo.findByFormId(trimmedId, !includeInactive);
    if (!record) {
      throw new NotFoundException('Form not found');
    }

    const isEmbedRequest = options.source === 'embed';
    let embedCount = Number(record.embed_count ?? 0);
    let lastEmbeddedUrl = record.last_embedded_url ?? null;

    if (isEmbedRequest) {
      const cleanUrl = options.pageUrl ? String(options.pageUrl).trim().slice(0, 500) : null;
      await this.formsRepo.recordEmbedUsage(trimmedId, cleanUrl, this.nowUtcSql());
      embedCount += 1;
      if (cleanUrl) {
        lastEmbeddedUrl = cleanUrl;
      }
    }

    const submissionCount = Number(record.submission_count ?? 0);
    const isEmbedded = Boolean(Number(record.is_embedded ?? 0)) || isEmbedRequest;
    const isUsedOnWebsite = isEmbedded || submissionCount > 0;

    return {
      success: true,
      message: 'OK',
      data: {
        formId: record.form_id,
        name: record.name,
        description: record.description ?? '',
        status: record.status,
        definition: this.safeJsonParse(record.definition, {}),
        is_lead_form: Number(record.is_lead_form),
        isEmbedded,
        embedCount,
        submissionCount,
        lastEmbeddedUrl,
        isUsedOnWebsite,
      },
    };
  }

  async updateSettings(formId: string, dto: UpdateSettingsDto, rawUserId?: string | number) {
    const trimmedId = (formId ?? '').trim();
    if (!trimmedId || trimmedId === 'null' || trimmedId === 'undefined') {
      throw new BadRequestException('Invalid formId');
    }

    const sanitizedPatch: Record<string, any> = {};
    let isLeadForm: number | null = null;

    for (const [key, value] of Object.entries(dto.patch ?? {})) {
      if (!ALLOWED_SETTINGS_KEYS.has(key)) {
        continue;
      }
      if (key === 'is_lead_form') {
        isLeadForm = this.parseBooleanFlag(value);
      } else {
        sanitizedPatch[key] = value;
      }
    }

    if (Object.keys(sanitizedPatch).length === 0 && isLeadForm === null) {
      throw new BadRequestException('No valid settings fields provided in patch');
    }

    const userId = this.normalizeUserId(rawUserId);
    const now = this.nowUtcSql();

    const updatedSettings = await this.formsRepo.updateFormSettings(
      trimmedId,
      sanitizedPatch,
      isLeadForm,
      userId,
      now,
    );

    if (!updatedSettings) {
      throw new NotFoundException('Form not found');
    }

    return {
      success: true,
      message: 'Form settings updated successfully',
      data: {
        settings: updatedSettings,
      },
    };
  }

  async updateStatus(
    formId: string,
    status: 'active' | 'inactive',
    rawUserId?: string | number,
  ) {
    const trimmedId = (formId ?? '').trim();
    if (!trimmedId) {
      throw new BadRequestException('Form ID is required');
    }

    const updated = await this.formsRepo.updateStatus(
      trimmedId,
      status,
      this.normalizeUserId(rawUserId),
      this.nowUtcSql(),
    );

    if (!updated) {
      throw new NotFoundException('Form not found');
    }

    return {
      success: true,
      message: `Form status updated to ${status}`,
      data: { formId: trimmedId, status },
    };
  }

  async getLastForm() {
    const lastForm = await this.formsRepo.findLastUpdatedForm();
    if (!lastForm) {
      throw new NotFoundException('No forms found');
    }

    return {
      success: true,
      message: 'Last form fetched successfully',
      data: {
        formId: lastForm.form_id,
        name: lastForm.name,
        status: lastForm.status,
        updatedAt: lastForm.updated_at,
      },
    };
  }

  async listForms(page = 1, limit = 20) {
    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
    const { items, total } = await this.formsRepo.listForms(safePage, safeLimit);

    return {
      success: true,
      message: 'Forms fetched successfully',
      data: {
        items: items.map((item) => {
          const isEmbedded = Boolean(Number(item.is_embedded ?? 0));
          const submissionCount = Number(item.submission_count ?? 0);
          return {
            id: item.id,
            formId: item.form_id,
            form_id: item.form_id,
            name: item.name,
            description: item.description ?? '',
            status: item.status,
            is_lead_form: Number(item.is_lead_form),
            isEmbedded,
            embedCount: Number(item.embed_count ?? 0),
            submissionCount,
            lastEmbeddedUrl: item.last_embedded_url ?? null,
            lastEmbeddedAt: item.last_embedded_at ?? null,
            isUsedOnWebsite: isEmbedded || submissionCount > 0,
            created_at: item.created_at,
            updated_at: item.updated_at,
          };
        }),
        pagination: {
          page: safePage,
          limit: safeLimit,
          total,
          totalPages: Math.ceil(total / safeLimit),
        },
      },
    };
  }

  async listSubmissions(formId: string, page = 1, limit = 20) {
    const trimmedId = (formId ?? '').trim();
    if (!trimmedId) {
      throw new BadRequestException('Form ID is required');
    }

    const form = await this.formsRepo.findByFormId(trimmedId, false);
    if (!form) {
      throw new NotFoundException('Form not found');
    }

    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
    const { items, total } = await this.formsRepo.listSubmissions(trimmedId, safePage, safeLimit);

    return {
      success: true,
      message: 'Submissions fetched successfully',
      data: {
        formId: trimmedId,
        items: items.map((row) => ({
          id: row.id,
          formId: row.form_id,
          submissionData: this.safeJsonParse(row.submission_data, {}),
          submittedAt: row.submitted_at,
        })),
        pagination: {
          page: safePage,
          limit: safeLimit,
          total,
          totalPages: Math.ceil(total / safeLimit),
        },
      },
    };
  }

  async submitForm(rawBody: Record<string, any>) {
    const body = this.normalizeSubmittedBody(rawBody);

    // 1. Honeypot check
    if (body.company_website && String(body.company_website).trim() !== '') {
      this.logger.warn(`Honeypot triggered for form_id=${body.form_id ?? 'unknown'}`);
      throw new BadRequestException('Spam detected');
    }

    // 2. Render-time bot detection
    const renderTime = Number(body._form_render_time);
    if (!Number.isFinite(renderTime) || renderTime < 2000) {
      throw new BadRequestException('Suspicious submission detected');
    }

    // 3. Form lookup
    const formId = typeof body.form_id === 'string' ? body.form_id.trim() : '';
    if (!formId) {
      throw new BadRequestException('Missing form_id');
    }

    // 4. Optional Google reCAPTCHA v3 verification (skipped while RECAPTCHA_SECRET_KEY is not configured)
    // const recaptchaToken = body['g-recaptcha-response'];
    // TODO: Verify recaptchaToken against https://www.google.com/recaptcha/api/siteverify when site/secret keys are added.

    const formRecord = await this.formsRepo.findByFormId(formId, true);
    if (!formRecord) {
      throw new NotFoundException('Form not found');
    }

    const definition = this.safeJsonParse<{ fields?: CompiledField[] }>(formRecord.definition, {});
    const fields = Array.isArray(definition.fields) ? definition.fields : [];

    // 5. Dynamic field validation
    const validatedData: Record<string, any> = {};
    for (const field of fields) {
      const nameKey = field.nameKey || field.name;
      if (!nameKey) continue;

      const { hasValue, value } = this.validateAndExtractFieldValue(field, body);
      if (hasValue) {
        validatedData[nameKey] = value;
      }
    }

    // Preserve tracking UTM / referrer metadata if present
    for (const metaKey of [
      'utm_source',
      'utm_medium',
      'utm_campaign',
      'utm_term',
      'utm_content',
      'gclid',
      'fbclid',
      'w24_page_url',
      'w24_page_title',
      'w24_referrer',
    ]) {
      if (body[metaKey] !== undefined && body[metaKey] !== '') {
        validatedData[metaKey] = this.sanitizeString(String(body[metaKey]));
      }
    }

    const now = this.nowUtcSql();
    const isLeadForm = Number(formRecord.is_lead_form) === 1;
    const leadPayload = isLeadForm
      ? this.buildLeadPayload(validatedData, body, now, this.normalizeUserId(body.SadminID))
      : undefined;

    // 6. Atomic persistence of submission + optional lead creation
    const { submissionId, leadId } = await this.formsRepo.saveSubmissionAndOptionalLead({
      formId,
      submissionData: validatedData,
      submittedAt: now,
      isLeadForm,
      leadPayload,
    });

    return {
      success: true,
      message: 'Form submitted successfully',
      data: {
        submissionId,
        leadId,
      },
    };
  }

  async getFieldDefinitions() {
    try {
      const cols = await this.formsRepo.getCustomerColumnDefinitions();
      if (cols.length > 0) {
        return {
          success: true,
          message: 'Field definitions loaded',
          data: cols,
        };
      }
    } catch (error) {
      this.logger.warn(
        `Falling back to built-in ab_customer definitions: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    return {
      success: true,
      message: 'Field definitions loaded',
      data: DEFAULT_CUSTOMER_DEFINITIONS,
    };
  }

  getDropdownOptions(slug: string) {
    const cleanSlug = (slug ?? '').trim();
    const sublist = DEFAULT_DROPDOWN_OPTIONS[cleanSlug] ?? [];

    return {
      success: true,
      message: 'Dropdown options loaded',
      data: [{ sublist }],
    };
  }
}
