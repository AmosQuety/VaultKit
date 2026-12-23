import type { UserRole } from './auth.types';

/** Standard success envelope returned by every VaultKit API endpoint. */
export interface ApiSuccess<T> {
  success: true;
  data: T;
  meta?: PageMeta;
}

export interface ApiErrorBody {
  success: false;
  error: { code: ApiErrorCode | string; message: string; status: number; details?: unknown };
}

export interface PageMeta {
  cursor?: string | null;
  hasMore?: boolean;
  total?: number;
}

export type ApiErrorCode =
  | 'VALIDATION_ERROR'
  | 'MISSING_IDEMPOTENCY_KEY'
  | 'IDEMPOTENCY_KEY_REUSED'
  | 'MISSING_WORKSPACE'
  | 'INVALID_TOKEN'
  | 'SESSION_EXPIRED'
  | 'NOT_A_MEMBER'
  | 'INSUFFICIENT_PERMISSION'
  | 'RESOURCE_NOT_FOUND'
  | 'QUOTA_EXCEEDED'
  | 'PLAN_LIMIT_REACHED'
  | 'CONFLICT'
  | 'LINK_EXPIRED'
  | 'LINK_REVOKED'
  | 'PASSWORD_REQUIRED'
  | 'INVALID_PASSWORD'
  | 'RATE_LIMITED'
  | 'AUTHHUB_ERROR'
  | 'INTERNAL_ERROR';

export type ApprovalStatus = 'pending' | 'approved' | 'revision_requested';
export type AssetStatus = 'processing' | 'ready' | 'processing_failed';

export interface PreviewUrls {
  sm: string | null;
  md: string | null;
  lg: string | null;
}

export interface MemberSummary {
  id: string;
  name: string;
  avatar_url?: string | null;
}

export interface AssetListItem {
  id: string;
  name: string;
  file_type: string | null;
  extension: string | null;
  size_bytes: number;
  version_number: number;
  status: AssetStatus | string;
  approval_status: ApprovalStatus | string;
  blur_hash: string | null;
  collection_id: string | null;
  previews: PreviewUrls;
  tags: string[];
  uploaded_by: MemberSummary;
  created_at: string;
  updated_at: string;
}

export interface AssetVersionItem {
  version_number: number;
  size_bytes: number;
  content_hash: string;
  note: string | null;
  uploaded_by: string;
  created_at: string;
}

export interface AssetDetail extends AssetListItem {
  description: string | null;
  content_hash: string;
  metadata: Record<string, unknown> | null;
  download_url: string;
  download_url_expires_at: string;
  versions: AssetVersionItem[];
  collection: { id: string; name: string; path: string } | null;
}

export interface CollectionItem {
  id: string;
  name: string;
  path: string;
  parent_id: string | null;
  asset_count: number;
  child_count: number;
  created_at: string;
  updated_at: string;
}

export interface CollectionDetail extends CollectionItem {
  breadcrumbs: { id: string; name: string }[];
  children: CollectionItem[];
}

export interface WorkspaceDetail {
  id: string;
  name: string;
  slug: string;
  plan: string;
  logo_url: string | null;
  authhub_client_id: string;
  storage_quota_bytes: number;
  storage_used_bytes: number;
  storage_used_percent: number;
  member_count: number;
  limits: PlanLimits;
  created_at: string;
}

export interface PlanLimits {
  storage_bytes: number;
  members: number | null;
  active_share_links: number | null;
  uploads_per_minute: number;
  requests_per_minute: number;
}

export interface MemberItem {
  id: string;
  email: string;
  display_name: string | null;
  avatar_url: string | null;
  role: UserRole;
  joined_at: string | null;
  created_at: string;
}

export interface InviteItem {
  id: string;
  email: string;
  role: UserRole;
  expires_at: string;
  created_at: string;
}

export interface SessionInfo {
  user: { id: string; email: string; name: string | null };
  member: { id: string; role: UserRole; display_name: string | null };
  workspace: { id: string; name: string; slug: string; plan: string };
  scopes: string[];
}

export type SharePermission = 'view' | 'download';
export type ShareExpiry = '1h' | '24h' | '7d' | 'never' | 'custom';

export interface ShareLinkItem {
  id: string;
  token: string;
  url: string;
  whatsapp_url: string;
  link_type: 'asset' | 'collection';
  asset_id: string | null;
  collection_id: string | null;
  target_name: string;
  permission: SharePermission;
  is_whatsapp: boolean;
  single_use: boolean;
  password_protected: boolean;
  access_count: number;
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface PublicShareAsset {
  id: string;
  name: string;
  file_type: string | null;
  size_bytes: number;
  blur_hash: string | null;
  preview_url: string | null;
  download_url: string | null;
  approval_status: ApprovalStatus | string;
  uploaded_by: string;
  created_at: string;
}

export interface PublicShareView {
  link_type: 'asset' | 'collection';
  workspace: { name: string };
  permission: SharePermission;
  is_whatsapp: boolean;
  expires_at: string | null;
  collection: { name: string } | null;
  assets: PublicShareAsset[];
}

export interface NotificationItem {
  id: string;
  type: string;
  title: string;
  body: string | null;
  asset_id: string | null;
  read_at: string | null;
  created_at: string;
}

export interface NotificationPreferences {
  approval: boolean;
  upload_ready: boolean;
  share_accessed: boolean;
  quota_warning: boolean;
  member_joined: boolean;
}

export interface UploadInitResponse {
  session_id: string;
  chunk_size_bytes: number;
  total_chunks: number;
  uploaded_chunks: number;
  uploaded_chunk_indexes: number[];
  expires_at: string;
}

export interface UploadCompleteResponse {
  asset_id: string;
  name: string;
  status: string;
  version_number: number;
  message: string;
}
