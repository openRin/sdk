export interface KernelDbTables {
  users: {
    id: number;
    username: string;
    display_name: string;
    email: string | null;
    avatar_url: string | null;
    password_hash: string | null;
    role: string;
    status: string;
    created_at: string;
    updated_at: string;
  };
  oauth_accounts: {
    id: number;
    user_id: number;
    provider: string;
    provider_user_id: string;
    access_token_enc: string | null;
    created_at: string;
  };
  sessions: {
    id: string;
    user_id: number;
    token_hash: string;
    refresh_token_hash: string | null;
    mode: string;
    user_agent: string;
    ip_address: string;
    expires_at: string;
    revoked_at: string | null;
    created_at: string;
  };
  api_tokens: {
    id: number;
    user_id: number;
    name: string;
    token_hash: string;
    prefix: string;
    scopes_json: string;
    last_used_at: string | null;
    expires_at: string | null;
    created_at: string;
  };
  site_settings: {
    key: string;
    value_json: string;
    is_public: number;
    updated_at: string;
  };
  plugin_kv: {
    plugin_id: string;
    key: string;
    value_json: string;
    updated_at: string;
  };
  plugin_tables: {
    plugin_id: string;
    table_name: string;
    created_at: string;
  };
  site_assets: {
    key: string;
    content_type: string;
    data_base64: string;
    size_bytes: number;
    created_at: string;
  };
}
