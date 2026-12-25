import { Injectable } from '@nestjs/common';
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { DatabaseService } from '../database/database.service.js';
import type { DefinitionFieldItem } from './forms.constants.js';

export interface FormConfigRow extends RowDataPacket {
  id: number;
  form_id: string;
  name: string;
  description: string | null;
  status: 'active' | 'inactive';
  is_lead_form: number;
  is_embedded: number;
  embed_count: number;
  last_embedded_url: string | null;
  last_embedded_at: Date | string | null;
  submission_count?: number;
  definition: string;
  created_by: number;
  updated_by: number | null;
  created_at: Date | string;
  updated_at: Date | string;
}

export interface SubmissionRow extends RowDataPacket {
  id: number;
  form_id: string;
  submission_data: string;
  submitted_at: Date | string;
}

@Injectable()
export class FormsRepository {
  constructor(private readonly db: DatabaseService) {}

  async findByFormId(formId: string, activeOnly = true): Promise<FormConfigRow | null> {
    const sql = activeOnly
      ? `SELECT c.id, c.form_id, c.name, c.description, c.status, c.is_lead_form,
                c.is_embedded, c.embed_count, c.last_embedded_url, c.last_embedded_at,
                (SELECT COUNT(*) FROM ab_form_submissions s WHERE s.form_id = c.form_id) AS submission_count,
                c.definition, c.created_by, c.updated_by, c.created_at, c.updated_at
         FROM ab_form_config c
         WHERE c.form_id = ? AND c.status = 'active'
         LIMIT 1`
      : `SELECT c.id, c.form_id, c.name, c.description, c.status, c.is_lead_form,
                c.is_embedded, c.embed_count, c.last_embedded_url, c.last_embedded_at,
                (SELECT COUNT(*) FROM ab_form_submissions s WHERE s.form_id = c.form_id) AS submission_count,
                c.definition, c.created_by, c.updated_by, c.created_at, c.updated_at
         FROM ab_form_config c
         WHERE c.form_id = ?
         LIMIT 1`;

    const rows = await this.db.query<FormConfigRow[]>(sql, [formId]);
    return rows?.[0] ?? null;
  }

  async recordEmbedUsage(formId: string, pageUrl: string | null, now: string): Promise<void> {
    await this.db.query<ResultSetHeader>(
      `UPDATE ab_form_config
       SET is_embedded = 1,
           embed_count = embed_count + 1,
           last_embedded_url = COALESCE(NULLIF(?, ''), last_embedded_url),
           last_embedded_at = ?
       WHERE form_id = ?`,
      [pageUrl ?? '', now, formId],
    );
  }

  async upsertFormDefinition(data: {
    formId: string;
    name: string;
    description: string;
    status?: 'active' | 'inactive';
    definitionJson: string;
    isLeadForm: number;
    userId: number;
    now: string;
  }): Promise<{ isUpdate: boolean }> {
    return this.db.transaction(async (conn: PoolConnection) => {
      const [existing] = await conn.execute<RowDataPacket[]>(
        `SELECT form_id FROM ab_form_config WHERE form_id = ? LIMIT 1 FOR UPDATE`,
        [data.formId],
      );

      if (existing.length > 0) {
        await conn.execute<ResultSetHeader>(
          `UPDATE ab_form_config
           SET name = ?,
               description = ?,
               status = COALESCE(?, status),
               definition = ?,
               is_lead_form = ?,
               updated_by = ?,
               updated_at = ?
           WHERE form_id = ?`,
          [
            data.name,
            data.description,
            data.status ?? null,
            data.definitionJson,
            data.isLeadForm,
            data.userId,
            data.now,
            data.formId,
          ],
        );
        return { isUpdate: true };
      }

      await conn.execute<ResultSetHeader>(
        `INSERT INTO ab_form_config
           (form_id, name, description, status, is_lead_form, definition, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          data.formId,
          data.name,
          data.description,
          data.status ?? 'active',
          data.isLeadForm,
          data.definitionJson,
          data.userId,
          data.now,
          data.now,
        ],
      );

      return { isUpdate: false };
    });
  }

  async updateFormSettings(
    formId: string,
    patch: Record<string, any>,
    isLeadForm: number | null,
    userId: number,
    now: string,
  ): Promise<Record<string, any> | null> {
    return this.db.transaction(async (conn: PoolConnection) => {
      const [rows] = await conn.execute<FormConfigRow[]>(
        `SELECT id, definition, is_lead_form
         FROM ab_form_config
         WHERE form_id = ?
         LIMIT 1
         FOR UPDATE`,
        [formId],
      );

      const record = rows?.[0];
      if (!record) {
        return null;
      }

      let definition: Record<string, any> = {};
      try {
        definition =
          typeof record.definition === 'string'
            ? (JSON.parse(record.definition) as Record<string, any>)
            : ((record.definition ?? {}) as Record<string, any>);
      } catch {
        definition = {};
      }

      const existingSettings =
        definition.settings && typeof definition.settings === 'object'
          ? (definition.settings as Record<string, any>)
          : {};

      const mergedSettings = {
        ...existingSettings,
        ...patch,
      };

      const updatedDefinition = {
        ...definition,
        settings: mergedSettings,
      };

      await conn.execute<ResultSetHeader>(
        `UPDATE ab_form_config
         SET definition = ?,
             is_lead_form = COALESCE(?, is_lead_form),
             updated_by = ?,
             updated_at = ?
         WHERE form_id = ?`,
        [JSON.stringify(updatedDefinition), isLeadForm, userId, now, formId],
      );

      return mergedSettings;
    });
  }

  async updateStatus(
    formId: string,
    status: 'active' | 'inactive',
    userId: number,
    now: string,
  ): Promise<boolean> {
    const result = await this.db.query<ResultSetHeader>(
      `UPDATE ab_form_config
       SET status = ?, updated_by = ?, updated_at = ?
       WHERE form_id = ?`,
      [status, userId, now, formId],
    );
    return result.affectedRows > 0;
  }

  async findLastUpdatedForm(): Promise<FormConfigRow | null> {
    const rows = await this.db.query<FormConfigRow[]>(
      `SELECT form_id, name, status, updated_at, created_at
       FROM ab_form_config
       ORDER BY updated_at DESC, id DESC
       LIMIT 1`,
    );
    return rows?.[0] ?? null;
  }

  async listForms(page: number, limit: number): Promise<{ items: FormConfigRow[]; total: number }> {
    const offset = (page - 1) * limit;
    const countRows = await this.db.query<Array<RowDataPacket & { total: number }>>(
      `SELECT COUNT(*) AS total FROM ab_form_config`,
    );
    const total = Number(countRows?.[0]?.total ?? 0);

    const items = await this.db.query<FormConfigRow[]>(
      `SELECT c.id, c.form_id, c.name, c.description, c.status, c.is_lead_form,
              c.is_embedded, c.embed_count, c.last_embedded_url, c.last_embedded_at,
              (SELECT COUNT(*) FROM ab_form_submissions s WHERE s.form_id = c.form_id) AS submission_count,
              c.created_by, c.updated_by, c.created_at, c.updated_at
       FROM ab_form_config c
       ORDER BY c.updated_at DESC, c.id DESC
       LIMIT ? OFFSET ?`,
      [limit, offset],
    );

    return { items, total };
  }

  async listSubmissions(
    formId: string,
    page: number,
    limit: number,
  ): Promise<{ items: SubmissionRow[]; total: number }> {
    const offset = (page - 1) * limit;
    const countRows = await this.db.query<Array<RowDataPacket & { total: number }>>(
      `SELECT COUNT(*) AS total FROM ab_form_submissions WHERE form_id = ?`,
      [formId],
    );
    const total = Number(countRows?.[0]?.total ?? 0);

    const items = await this.db.query<SubmissionRow[]>(
      `SELECT id, form_id, submission_data, submitted_at
       FROM ab_form_submissions
       WHERE form_id = ?
       ORDER BY submitted_at DESC, id DESC
       LIMIT ? OFFSET ?`,
      [formId, limit, offset],
    );

    return { items, total };
  }

  async saveSubmissionAndOptionalLead(params: {
    formId: string;
    submissionData: Record<string, any>;
    submittedAt: string;
    isLeadForm: boolean;
    leadPayload?: Record<string, any>;
  }): Promise<{ submissionId: number; leadId: number | null }> {
    return this.db.transaction(async (conn: PoolConnection) => {
      const [subResult] = await conn.execute<ResultSetHeader>(
        `INSERT INTO ab_form_submissions (form_id, submission_data, submitted_at)
         VALUES (?, ?, ?)`,
        [params.formId, JSON.stringify(params.submissionData), params.submittedAt],
      );

      let leadId: number | null = null;

      if (params.isLeadForm && params.leadPayload) {
        const columns = Object.keys(params.leadPayload);
        const placeholders = columns.map(() => '?').join(', ');
        const values = Object.values(params.leadPayload);

        const [leadResult] = await conn.execute<ResultSetHeader>(
          `INSERT INTO ab_customer (${columns.join(', ')}) VALUES (${placeholders})`,
          values,
        );
        leadId = leadResult.insertId;
      }

      return {
        submissionId: subResult.insertId,
        leadId,
      };
    });
  }

  async getCustomerColumnDefinitions(): Promise<DefinitionFieldItem[]> {
    const rows = await this.db.query<Array<RowDataPacket & DefinitionFieldItem>>(
      `SELECT COLUMN_NAME AS Field, COLUMN_TYPE AS Type
       FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE()
         AND TABLE_NAME = 'ab_customer'
       ORDER BY ORDINAL_POSITION ASC`,
    );
    return rows ?? [];
  }
}
