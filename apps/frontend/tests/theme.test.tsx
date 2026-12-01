import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ThemeToggle } from '../src/components/ui/ThemeToggle';
import { pageVariants, reducedPageVariants } from '../src/lib/motion';
import { THEME_STORAGE_KEY, applyTheme, initialTheme, useThemeStore } from '../src/store/theme';
import { colorTokens } from '../tailwind.config';

// Vitest runs with the workspace directory as cwd.
const css = readFileSync(join(process.cwd(), 'src', 'styles', 'index.css'), 'utf8');
const html = readFileSync(join(process.cwd(), 'index.html'), 'utf8');

function block(selector: string): string {
  const start = css.indexOf(selector);
  expect(start).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf('}', start));
}

describe('design tokens (planning.md 10.1)', () => {
  const light: Record<string, string> = {
    '--cream': '#faf6ef',
    '--paper': '#ffffff',
    '--ink': '#1f1a17',
    '--ink-soft': '#6b625b',
    '--maroon': '#7a1f2b',
    '--maroon-dark': '#5c1520',
    '--saffron': '#d98e04',
    '--olive': '#4f6f3a',
    '--terracotta': '#c4572f',
    '--line': '#e8dfd2',
  };

  it('defines every light palette value from the spec', () => {
    const root = block(':root {');
    for (const [name, value] of Object.entries(light)) {
      expect(root).toContain(`${name}: ${value};`);
    }
  });

  it('defines a dark theme with the #17120F background', () => {
    expect(block(":root[data-theme='dark']")).toContain('--cream: #17120f;');
  });

  it('exposes every token as a Tailwind colour backed by a CSS variable', () => {
    expect(Object.keys(colorTokens).sort()).toEqual(
      Object.keys(light)
        .map((k) => k.slice(2))
        .sort(),
    );
    for (const v of Object.values(colorTokens)) expect(v).toMatch(/^var\(--[a-z-]+\)$/);
  });

  it('loads Playfair Display and Inter with display=swap', () => {
    expect(html).toContain('family=Playfair+Display');
    expect(html).toContain('family=Inter');
    expect(html).toContain('display=swap');
    expect(css).toContain("'Playfair Display', Georgia");
  });

  it('honours prefers-reduced-motion in CSS', () => {
    expect(css).toContain('prefers-reduced-motion: reduce');
  });
});

describe('dark mode', () => {
  it('toggle applies the theme to <html> and persists it', () => {
    applyTheme('light');
    useThemeStore.setState({ theme: 'light' });
    render(<ThemeToggle />);
    const toggle = screen.getByRole('switch', { name: /dark mode/i });
    expect(toggle).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(toggle);
    expect(document.documentElement.dataset['theme']).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(toggle).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(toggle);
    expect(document.documentElement.dataset['theme']).toBe('light');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
  });

  it('restores a persisted theme', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    expect(initialTheme()).toBe('dark');
  });

  it('ignores a corrupt stored value and falls back to the OS preference', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'purple');
    window.matchMedia = vi.fn().mockReturnValue({ matches: true }) as never;
    expect(initialTheme()).toBe('dark');
  });
});

describe('page transition variants', () => {
  it('slides 12px up over 250ms ease-out', () => {
    expect(pageVariants['initial']).toEqual({ opacity: 0, y: 12 });
    const animate = pageVariants['animate'] as { transition: { duration: number; ease: string } };
    expect(animate.transition).toMatchObject({ duration: 0.25, ease: 'easeOut' });
  });

  it('drops transforms for reduced motion', () => {
    expect(reducedPageVariants['initial']).toEqual({ opacity: 0 });
  });
});
