import { describe, it, expect } from 'vitest';
import { isSensitiveField, type FieldAttrs } from '../../src/shared/fieldMatcher';

function attrs(partial: Partial<FieldAttrs>): FieldAttrs {
  return {
    type: null,
    autocomplete: null,
    name: null,
    id: null,
    placeholder: null,
    ariaLabel: null,
    ...partial,
  };
}

describe('isSensitiveField', () => {
  it('matches password and email types', () => {
    expect(isSensitiveField(attrs({ type: 'password' }))).toBe(true);
    expect(isSensitiveField(attrs({ type: 'email' }))).toBe(true);
    expect(isSensitiveField(attrs({ type: 'EMAIL' }))).toBe(true);
  });

  it('matches sensitive autocomplete tokens, including token lists', () => {
    expect(isSensitiveField(attrs({ type: 'text', autocomplete: 'username' }))).toBe(true);
    expect(isSensitiveField(attrs({ type: 'text', autocomplete: 'current-password' }))).toBe(true);
    expect(isSensitiveField(attrs({ type: 'text', autocomplete: 'new-password' }))).toBe(true);
    expect(isSensitiveField(attrs({ type: 'text', autocomplete: 'tel' }))).toBe(true);
    expect(
      isSensitiveField(attrs({ type: 'text', autocomplete: 'section-blue shipping email' })),
    ).toBe(true);
  });

  it('matches name/id/placeholder/aria-label heuristics on text inputs', () => {
    expect(isSensitiveField(attrs({ type: 'text', name: 'login' }))).toBe(true);
    expect(isSensitiveField(attrs({ name: 'user_name' }))).toBe(true); // missing type == text
    expect(isSensitiveField(attrs({ type: 'text', id: 'e-mail' }))).toBe(true);
    expect(isSensitiveField(attrs({ type: 'text', placeholder: 'Phone number' }))).toBe(true);
    expect(isSensitiveField(attrs({ type: 'text', ariaLabel: 'Email address' }))).toBe(true);
  });

  it('treats an empty type attribute as text for heuristic matching', () => {
    expect(isSensitiveField(attrs({ type: '', name: 'username' }))).toBe(true);
  });

  it('does not apply heuristics to non-text types', () => {
    expect(isSensitiveField(attrs({ type: 'search', name: 'user-search' }))).toBe(false);
    expect(isSensitiveField(attrs({ type: 'checkbox', name: 'login-remember' }))).toBe(false);
  });

  it('rejects plain fields', () => {
    expect(isSensitiveField(attrs({ type: 'text', name: 'comment' }))).toBe(false);
    expect(isSensitiveField(attrs({ type: 'text' }))).toBe(false);
    expect(isSensitiveField(attrs({ type: 'text', autocomplete: 'street-address' }))).toBe(false);
  });
});
