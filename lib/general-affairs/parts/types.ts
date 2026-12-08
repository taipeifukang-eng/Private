export type PartPayload = {
  name: string;
  part_code?: string | null;
  barcode?: string | null;
  brand?: string | null;
  model?: string | null;
  specification?: string | null;
  description?: string | null;
  base_unit: string;
  purchase_unit?: string | null;
  purchase_to_base_rate?: number | null;
  minimum_issue_qty?: number;
  allow_fractional_issue?: boolean;
  allow_unpacking?: boolean;
  image_path?: string | null;
  specs?: Record<string, unknown>;
  tags?: string[];
  is_active?: boolean;
  notes?: string | null;
  default_warranty_months?: number | null;
  label_position_note?: string | null;
  dpos_code?: string | null;
};

export type PartWarning = {
  code: string;
  message: string;
  duplicate_count?: number;
};

export type PartListMeta = {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
};
