import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as mysql from 'mysql2/promise';

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private readonly logger = new Logger(DatabaseService.name);
  private readonly pool: mysql.Pool;

  constructor(private readonly config: ConfigService) {
    this.pool = mysql.createPool({
      host: this.config.get<string>('DB_HOST', 'localhost'),
      port: Number(this.config.get<string>('DB_PORT', '3306')),
      user: this.config.get<string>('DB_USER', 'root'),
      password: this.config.get<string>('DB_PASSWORD', ''),
      database: this.config.get<string>('DB_NAME', 'formbuilder_db'),
      waitForConnections: true,
      connectionLimit: 20,
      queueLimit: 100,
      timezone: '+00:00',
      connectTimeout: 10000,
    });
  }

  async query<T = any>(sql: string, params: any[] = []): Promise<T> {
    try {
      const [result] =
        params && params.length > 0
          ? await this.pool.execute(sql, params)
          : await this.pool.query(sql);
      return result as T;
    } catch (error) {
      this.logger.error(`DB query failed: ${sql}`, error instanceof Error ? error.stack : undefined);
      throw error;
    }
  }

  async bulkQuery<T = any>(sql: string, params: any[] = []): Promise<T> {
    try {
      const [result] = await this.pool.query(sql, params);
      return result as T;
    } catch (error) {
      this.logger.error(
        `DB bulk query failed: ${sql}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    }
  }

  async getConnection(): Promise<mysql.PoolConnection> {
    return this.pool.getConnection();
  }

  async transaction<T>(callback: (conn: mysql.PoolConnection) => Promise<T>): Promise<T> {
    const connection = await this.pool.getConnection();

    try {
      await connection.beginTransaction();
      const result = await callback(connection);
      await connection.commit();
      return result;
    } catch (error) {
      await connection.rollback();
      this.logger.error('DB transaction rolled back', error instanceof Error ? error.stack : undefined);
      throw error;
    } finally {
      connection.release();
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
    this.logger.log('MySQL pool closed');
  }
}
