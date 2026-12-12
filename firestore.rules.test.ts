// Phase 0 Security Test Specification for Nexus Firestore Rules
// Verifies the Dirty Dozen payloads against firestore.rules expectations.
// Note: Executed with @firebase/rules-unit-testing when Firebase Emulator is running.

export const DIRTY_DOZEN_CASES = [
  { name: '01_unauthenticated_read_write', expected: 'PERMISSION_DENIED' },
  { name: '02_unverified_email_create_child', expected: 'PERMISSION_DENIED' },
  { name: '03_identity_spoofing_parentId', expected: 'PERMISSION_DENIED' },
  { name: '04_shadow_field_isAdmin', expected: 'PERMISSION_DENIED' },
  { name: '05_pii_blanket_read_private_info', expected: 'PERMISSION_DENIED' },
  { name: '06_unbounded_list_children_without_owner_filter', expected: 'PERMISSION_DENIED' },
  { name: '07_id_poisoning_invalid_chars', expected: 'PERMISSION_DENIED' },
  { name: '08_boundary_poisoning_age_99_or_invalid_os', expected: 'PERMISSION_DENIED' },
  { name: '09_immutable_parentId_tampering', expected: 'PERMISSION_DENIED' },
  { name: '10_client_forged_createdAt_timestamp', expected: 'PERMISSION_DENIED' },
  { name: '11_cross_tenant_subcollection_write', expected: 'PERMISSION_DENIED' },
  { name: '12_terminal_alert_reviewed_tampering', expected: 'PERMISSION_DENIED' },
] as const;
