import { BadRequestException, NotFoundException } from '@nestjs/common';
import { vi } from 'vitest';
import type { FormsRepository } from './forms.repository.js';
import { FormsService } from './forms.service.js';

describe('FormsService', () => {
  let service: FormsService;
  let mockRepo: {
    findByFormId: ReturnType<typeof vi.fn>;
    recordEmbedUsage: ReturnType<typeof vi.fn>;
    upsertFormDefinition: ReturnType<typeof vi.fn>;
    updateFormSettings: ReturnType<typeof vi.fn>;
    updateStatus: ReturnType<typeof vi.fn>;
    findLastUpdatedForm: ReturnType<typeof vi.fn>;
    listForms: ReturnType<typeof vi.fn>;
    listSubmissions: ReturnType<typeof vi.fn>;
    saveSubmissionAndOptionalLead: ReturnType<typeof vi.fn>;
    getCustomerColumnDefinitions: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    mockRepo = {
      findByFormId: vi.fn(),
      recordEmbedUsage: vi.fn(),
      upsertFormDefinition: vi.fn(),
      updateFormSettings: vi.fn(),
      updateStatus: vi.fn(),
      findLastUpdatedForm: vi.fn(),
      listForms: vi.fn(),
      listSubmissions: vi.fn(),
      saveSubmissionAndOptionalLead: vi.fn(),
      getCustomerColumnDefinitions: vi.fn(),
    };
    service = new FormsService(mockRepo as unknown as FormsRepository);
  });

  describe('saveDefinition', () => {
    it('creates a new active form by default', async () => {
      mockRepo.upsertFormDefinition.mockResolvedValue({ isUpdate: false });

      const res = await service.saveDefinition(
        {
          formId: 'abc123',
          name: 'Lead Capture',
          description: 'Desc',
          definition: { fields: [], settings: {} },
          is_lead_form: 1,
        },
        7,
      );

      expect(res).toEqual({
        success: true,
        isUpdate: false,
        message: 'Form definition saved successfully',
        data: { formId: 'abc123', status: 'active' },
      });
      expect(mockRepo.upsertFormDefinition).toHaveBeenCalledWith(
        expect.objectContaining({
          formId: 'abc123',
          name: 'Lead Capture',
          status: 'active',
          isLeadForm: 1,
          userId: 7,
        }),
      );
    });

    it('reports isUpdate=true when updating an existing form', async () => {
      mockRepo.upsertFormDefinition.mockResolvedValue({ isUpdate: true });

      const res = await service.saveDefinition({
        formId: 'abc123',
        name: 'Updated Name',
        definition: { fields: [] },
      });

      expect(res.isUpdate).toBe(true);
      expect(res.message).toBe('Form definition updated successfully');
    });
  });

  describe('getForm', () => {
    it('returns parsed definition and usage flags for an active form', async () => {
      mockRepo.findByFormId.mockResolvedValue({
        form_id: 'f1',
        name: 'Contact',
        description: 'Contact us',
        status: 'active',
        is_lead_form: 0,
        is_embedded: 0,
        embed_count: 0,
        submission_count: 0,
        last_embedded_url: null,
        definition: JSON.stringify({ settings: { display_mode: 'inline' }, fields: [] }),
      });

      const res = await service.getForm('f1');
      expect(res.data).toEqual({
        formId: 'f1',
        name: 'Contact',
        description: 'Contact us',
        status: 'active',
        is_lead_form: 0,
        isEmbedded: false,
        embedCount: 0,
        submissionCount: 0,
        lastEmbeddedUrl: null,
        isUsedOnWebsite: false,
        definition: { settings: { display_mode: 'inline' }, fields: [] },
      });
      expect(mockRepo.recordEmbedUsage).not.toHaveBeenCalled();
    });

    it('records embed usage and marks isUsedOnWebsite=true when source=embed', async () => {
      mockRepo.findByFormId.mockResolvedValue({
        form_id: 'f1',
        name: 'Contact',
        description: '',
        status: 'active',
        is_lead_form: 0,
        is_embedded: 0,
        embed_count: 0,
        submission_count: 0,
        last_embedded_url: null,
        definition: JSON.stringify({ settings: {}, fields: [] }),
      });
      mockRepo.recordEmbedUsage.mockResolvedValue(undefined);

      const res = await service.getForm('f1', {
        source: 'embed',
        pageUrl: 'https://example.com/contact',
      });

      expect(mockRepo.recordEmbedUsage).toHaveBeenCalledWith(
        'f1',
        'https://example.com/contact',
        expect.any(String),
      );
      expect(res.data.isEmbedded).toBe(true);
      expect(res.data.embedCount).toBe(1);
      expect(res.data.lastEmbeddedUrl).toBe('https://example.com/contact');
      expect(res.data.isUsedOnWebsite).toBe(true);
    });

    it('throws NotFoundException when form does not exist', async () => {
      mockRepo.findByFormId.mockResolvedValue(null);
      await expect(service.getForm('missing')).rejects.toThrow(NotFoundException);
    });
  });

  describe('updateSettings', () => {
    it('strips disallowed keys and extracts is_lead_form', async () => {
      mockRepo.updateFormSettings.mockResolvedValue({ display_mode: 'popup' });

      const res = await service.updateSettings('f1', {
        patch: {
          display_mode: 'popup',
          is_lead_form: 1,
          malicious_key: 'ignored',
        },
      });

      expect(mockRepo.updateFormSettings).toHaveBeenCalledWith(
        'f1',
        { display_mode: 'popup' },
        1,
        1,
        expect.any(String),
      );
      expect(res.data.settings).toEqual({ display_mode: 'popup' });
    });

    it('throws NotFoundException if form is not found', async () => {
      mockRepo.updateFormSettings.mockResolvedValue(null);
      await expect(
        service.updateSettings('missing', { patch: { display_mode: 'popup' } }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('submitForm', () => {
    const sampleDefinition = {
      fields: [
        { type: 'short_text', label: 'Full Name', nameKey: 'full_name', required: true },
        { type: 'email', label: 'Email', nameKey: 'email', required: true },
        { type: 'checkbox', label: 'Topics', nameKey: 'topics', required: false },
        { type: 'number', label: 'Seats', nameKey: 'seats', min: 1, max: 10, required: false },
      ],
    };

    it('rejects honeypot spam submissions', async () => {
      await expect(
        service.submitForm({
          form_id: 'f1',
          _form_render_time: 5000,
          company_website: 'http://spam.example',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects too-fast bot submissions (<2000ms)', async () => {
      await expect(
        service.submitForm({
          form_id: 'f1',
          _form_render_time: 500,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('validates fields and normalizes checkbox[] arrays for non-lead forms', async () => {
      mockRepo.findByFormId.mockResolvedValue({
        form_id: 'f1',
        is_lead_form: 0,
        definition: JSON.stringify(sampleDefinition),
      });
      mockRepo.saveSubmissionAndOptionalLead.mockResolvedValue({ submissionId: 10, leadId: null });

      const res = await service.submitForm({
        form_id: 'f1',
        _form_render_time: 3500,
        full_name: 'Sohan',
        email: 'sohan@example.com',
        'topics[]': ['news', 'updates'],
        seats: '4',
      });

      expect(res.data).toEqual({ submissionId: 10, leadId: null });
      expect(mockRepo.saveSubmissionAndOptionalLead).toHaveBeenCalledWith(
        expect.objectContaining({
          formId: 'f1',
          isLeadForm: false,
          leadPayload: undefined,
          submissionData: {
            full_name: 'Sohan',
            email: 'sohan@example.com',
            topics: ['news', 'updates'],
            seats: 4,
          },
        }),
      );
    });

    it('maps full_name to ab_customer.name and coerces country_code for lead forms', async () => {
      mockRepo.findByFormId.mockResolvedValue({
        form_id: 'lead1',
        is_lead_form: 1,
        definition: JSON.stringify({
          fields: [
            { type: 'short_text', label: 'Full Name', nameKey: 'full_name', required: true },
            { type: 'email', label: 'Email', nameKey: 'email', required: true },
            { type: 'phone', label: 'Mobile', nameKey: 'mobile_no', required: false },
          ],
        }),
      });
      mockRepo.saveSubmissionAndOptionalLead.mockResolvedValue({ submissionId: 22, leadId: 99 });

      const res = await service.submitForm({
        form_id: 'lead1',
        _form_render_time: 4000,
        full_name: 'Jane Doe',
        email: 'jane@example.com',
        mobile_no: '9876543210',
        mobile_no_country: '+91',
      });

      expect(res.data).toEqual({ submissionId: 22, leadId: 99 });
      expect(mockRepo.saveSubmissionAndOptionalLead).toHaveBeenCalledWith(
        expect.objectContaining({
          isLeadForm: true,
          leadPayload: expect.objectContaining({
            name: 'Jane Doe',
            email: 'jane@example.com',
            mobile_no: '9876543210',
            country_code: 91,
            type: 'lead',
            status: 'active',
          }),
        }),
      );
    });

    it('fails before inserting submission if lead form has neither name nor full_name', async () => {
      mockRepo.findByFormId.mockResolvedValue({
        form_id: 'lead2',
        is_lead_form: 1,
        definition: JSON.stringify({
          fields: [{ type: 'email', label: 'Email', nameKey: 'email', required: true }],
        }),
      });

      await expect(
        service.submitForm({
          form_id: 'lead2',
          _form_render_time: 4000,
          email: 'only@example.com',
        }),
      ).rejects.toThrow(BadRequestException);

      expect(mockRepo.saveSubmissionAndOptionalLead).not.toHaveBeenCalled();
    });
  });

  describe('CMS replacements', () => {
    it('falls back to DEFAULT_CUSTOMER_DEFINITIONS when DB returns empty', async () => {
      mockRepo.getCustomerColumnDefinitions.mockResolvedValue([]);
      const res = await service.getFieldDefinitions();
      expect(res.success).toBe(true);
      expect(res.data.some((f) => f.Field === 'email')).toBe(true);
    });

    it('returns dropdown options sublist for known slugs', () => {
      const res = service.getDropdownOptions('lead_source');
      expect(res.data[0].sublist.length).toBeGreaterThan(0);
    });
  });
});
