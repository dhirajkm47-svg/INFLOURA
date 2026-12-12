import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import {
  type SocialAccount,
  type CreateSocialAccountInput,
  type UpdateSocialAccountInput,
  SocialAccountSchema,
} from '@infloura/schemas';
import type {
  ISocialAccountRepository,
  ListSocialAccountsOptions,
} from '../interfaces/social.interface.js';
import type { DatabaseInstance, InflouraDatabase } from '../client.js';

export class SqliteSocialAccountRepository implements ISocialAccountRepository {
  private readonly sqlite: Database.Database;

  constructor(dbOrInstance: InflouraDatabase | DatabaseInstance | Database.Database) {
    if ('sqlite' in dbOrInstance && 'db' in dbOrInstance) {
      this.sqlite = dbOrInstance.sqlite;
    } else if (typeof (dbOrInstance as any).prepare === 'function') {
      this.sqlite = dbOrInstance as Database.Database;
    } else {
      this.sqlite = (dbOrInstance as any).$client;
    }
  }

  public async createAccount(input: CreateSocialAccountInput): Promise<SocialAccount> {
    const id = input.id ?? `soc_${crypto.randomUUID()}`;
    const nowIso = new Date().toISOString();

    const stmt = this.sqlite.prepare(`
      INSERT INTO social_accounts (
        id, workspace_id, provider, provider_account_id, display_name, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      id,
      input.workspaceId,
      input.provider,
      input.providerAccountId,
      input.displayName,
      input.status ?? 'ACTIVE',
      nowIso,
      nowIso
    );

    const record = await this.getById(id, input.workspaceId);
    if (!record) {
      throw new Error(`Failed to retrieve newly created social account: ${id}`);
    }
    return record;
  }

  public async getById(id: string, workspaceId: string): Promise<SocialAccount | null> {
    const row = this.sqlite
      .prepare('SELECT * FROM social_accounts WHERE id = ? AND workspace_id = ?')
      .get(id, workspaceId);

    if (!row) return null;
    return this.mapRow(row);
  }

  public async getByProviderAccountId(
    provider: string,
    providerAccountId: string,
    workspaceId: string
  ): Promise<SocialAccount | null> {
    const row = this.sqlite
      .prepare(
        'SELECT * FROM social_accounts WHERE provider = ? AND provider_account_id = ? AND workspace_id = ?'
      )
      .get(provider, providerAccountId, workspaceId);

    if (!row) return null;
    return this.mapRow(row);
  }

  public async listByWorkspace(
    workspaceId: string,
    options?: ListSocialAccountsOptions
  ): Promise<SocialAccount[]> {
    let sql = 'SELECT * FROM social_accounts WHERE workspace_id = ?';
    const params: unknown[] = [workspaceId];

    if (options?.status) {
      sql += ' AND status = ?';
      params.push(options.status);
    }

    if (options?.provider) {
      sql += ' AND provider = ?';
      params.push(options.provider);
    }

    sql += ' ORDER BY created_at DESC';

    if (typeof options?.limit === 'number') {
      sql += ' LIMIT ?';
      params.push(options.limit);
      if (typeof options?.offset === 'number') {
        sql += ' OFFSET ?';
        params.push(options.offset);
      }
    }

    const rows = this.sqlite.prepare(sql).all(...params);
    return rows.map((r) => this.mapRow(r));
  }

  public async updateAccount(
    id: string,
    workspaceId: string,
    updates: UpdateSocialAccountInput
  ): Promise<SocialAccount> {
    const existing = await this.getById(id, workspaceId);
    if (!existing) {
      throw new Error(`Social account not found: id=${id}, workspaceId=${workspaceId}`);
    }

    const displayName = updates.displayName ?? existing.displayName;
    const status = updates.status ?? existing.status;
    const nowIso = new Date().toISOString();

    this.sqlite
      .prepare(
        'UPDATE social_accounts SET display_name = ?, status = ?, updated_at = ? WHERE id = ? AND workspace_id = ?'
      )
      .run(displayName, status, nowIso, id, workspaceId);

    const updated = await this.getById(id, workspaceId);
    if (!updated) {
      throw new Error(`Failed to retrieve updated social account: ${id}`);
    }
    return updated;
  }

  public async deleteAccount(id: string, workspaceId: string): Promise<boolean> {
    const info = this.sqlite
      .prepare('DELETE FROM social_accounts WHERE id = ? AND workspace_id = ?')
      .run(id, workspaceId);

    return info.changes > 0;
  }

  private mapRow(row: any): SocialAccount {
    return SocialAccountSchema.parse({
      id: row.id,
      workspaceId: row.workspace_id,
      provider: row.provider,
      providerAccountId: row.provider_account_id,
      displayName: row.display_name,
      status: row.status,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  }
}
