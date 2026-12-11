import { describe, expect, it } from 'vitest';

import { AdminConfigTypes } from '@/types/admin';
import {
  CONNECTORS_LABEL,
  MODEL_ENDPOINTS_LABEL,
  adminConfigLabel,
} from '@/utils/app/admin';

describe('adminConfigLabel', () => {
  it('shows a provider-neutral label for the endpoints config', () => {
    expect(adminConfigLabel(AdminConfigTypes.OPENAI_ENDPOINTS)).toBe(
      MODEL_ENDPOINTS_LABEL,
    );
    expect(MODEL_ENDPOINTS_LABEL).not.toMatch(/openai/i);
  });

  it('keeps the connectors label and passes other configs through', () => {
    expect(adminConfigLabel(AdminConfigTypes.INTEGRATIONS)).toBe(
      CONNECTORS_LABEL,
    );
    expect(adminConfigLabel(AdminConfigTypes.FEATURE_FLAGS)).toBe(
      AdminConfigTypes.FEATURE_FLAGS,
    );
  });
});
