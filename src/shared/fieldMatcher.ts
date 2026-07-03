const SENSITIVE_AUTOCOMPLETE = new Set([
  'username',
  'email',
  'current-password',
  'new-password',
  'tel',
]);

const NAME_HEURISTIC = /login|user|e-?mail|phone|tel/i;

export interface FieldAttrs {
  type: string | null;
  autocomplete: string | null;
  name: string | null;
  id: string | null;
  placeholder: string | null;
  ariaLabel: string | null;
}

export function isSensitiveField(attrs: FieldAttrs): boolean {
  const type = ((attrs.type ?? 'text').trim().toLowerCase()) || 'text';
  if (type === 'password' || type === 'email') return true;

  const tokens = (attrs.autocomplete ?? '').trim().toLowerCase().split(/\s+/);
  if (tokens.some((t) => SENSITIVE_AUTOCOMPLETE.has(t))) return true;

  if (type !== 'text') return false;
  return [attrs.name, attrs.id, attrs.placeholder, attrs.ariaLabel].some(
    (v) => v !== null && NAME_HEURISTIC.test(v),
  );
}
